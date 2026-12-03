import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Plan, PLANS, periodFor, planFor } from './plans';
import { LifecycleService } from '../observability/lifecycle.service';

export interface UsageState {
  plan: Plan;
  period: string;
  used: number;
  limit: number | null;
  remaining: number | null;
  exhausted: boolean;
}

export interface UsageReservation {
  allowed: boolean;
  reservationId: string | null;
  state: UsageState;
}

@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(
    private prisma: PrismaService,
    private lifecycle: LifecycleService,
  ) {}

  async stateFor(tenantId: string, planId: string | null | undefined, now = new Date()): Promise<UsageState> {
    const plan = planFor(planId);
    const period = periodFor(plan, now);

    const row = await this.prisma.searchUsage.findUnique({
      where: { tenantId_period: { tenantId, period } },
    });
    const used = row?.count ?? 0;
    const limit = plan.aiSearches;

    return {
      plan, period, used, limit,
      remaining: limit === null ? null : Math.max(0, limit - used),
      exhausted: limit !== null && used >= limit,
    };
  }

  async reserveAiSearch(
    tenantId: string,
    planId: string | null | undefined,
    now = new Date(),
  ): Promise<UsageReservation> {
    const plan = planFor(planId);
    const period = periodFor(plan, now);

    if (plan.aiSearches === null) {
      return {
        allowed: true,
        reservationId: null,
        state: this.toState(plan, period, 0),
      };
    }

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const usage = await tx.searchUsage.upsert({
            where: { tenantId_period: { tenantId, period } },
            update: { count: { increment: 0 } },
            create: { tenantId, period, count: 0 },
          });

          await tx.aiSearchReservation.updateMany({
            where: { tenantId, period, status: 'pending', expiresAt: { lte: now } },
            data: { status: 'released', completedAt: now },
          });
          const pending = await tx.aiSearchReservation.count({
            where: { tenantId, period, status: 'pending', expiresAt: { gt: now } },
          });
          const state = this.toState(plan, period, usage.count);
          if (usage.count + pending >= plan.aiSearches!) {
            return { allowed: false, reservationId: null, state: { ...state, remaining: 0, exhausted: true } };
          }

          const reservation = await tx.aiSearchReservation.create({
            data: {
              tenantId,
              period,
              status: 'pending',
              expiresAt: new Date(now.getTime() + 5 * 60_000),
            },
          });
          return { allowed: true, reservationId: reservation.id, state };
        }, { isolationLevel: 'Serializable' });
      } catch (error) {
        if ((error as { code?: string })?.code !== 'P2034' || attempt === 3) throw error;
        this.logger.warn(`Retrying AI usage reservation after write conflict (${attempt}/3)`);
      }
    }
    throw new Error('Could not reserve AI usage');
  }

  async commitAiSearch(reservationId: string, tenantId: string, period: string): Promise<number | null> {
    const count = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.aiSearchReservation.updateMany({
        where: { id: reservationId, tenantId, period, status: 'pending' },
        data: { status: 'committed', completedAt: new Date() },
      });
      if (changed.count !== 1) return null;

      const usage = await tx.searchUsage.upsert({
        where: { tenantId_period: { tenantId, period } },
        update: { count: { increment: 1 } },
        create: { tenantId, period, count: 1 },
      });
      return usage.count;
    });
    if (count !== null && period === 'trial' && count >= (PLANS.trial.aiSearches ?? Number.MAX_SAFE_INTEGER)) {
      await this.lifecycle.trialExhausted(tenantId, PLANS.trial.aiSearches!);
    }
    return count;
  }

  async releaseAiSearch(reservationId: string): Promise<boolean> {
    const changed = await this.prisma.aiSearchReservation.updateMany({
      where: { id: reservationId, status: 'pending' },
      data: { status: 'released', completedAt: new Date() },
    });
    return changed.count === 1;
  }

  private toState(plan: Plan, period: string, used: number): UsageState {
    const limit = plan.aiSearches;
    return {
      plan,
      period,
      used,
      limit,
      remaining: limit === null ? null : Math.max(0, limit - used),
      exhausted: limit !== null && used >= limit,
    };
  }
}
