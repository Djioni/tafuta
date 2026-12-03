import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { logEvent } from './events';

@Injectable()
export class LifecycleService {
  private readonly logger = new Logger(LifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  async themeBlockActivated(tenantId: string, shop: string): Promise<void> {
    const result = await this.prisma.tenant.updateMany({
      where: { id: tenantId, themeBlockActivatedAt: null },
      data: { themeBlockActivatedAt: new Date() },
    });
    if (result.count === 1) logEvent(this.logger, 'theme_block_activated', { tenantId, shop });
  }

  async firstSearch(tenantId: string, shop: string): Promise<void> {
    const result = await this.prisma.tenant.updateMany({
      where: { id: tenantId, firstSearchAt: null },
      data: { firstSearchAt: new Date() },
    });
    if (result.count === 1) logEvent(this.logger, 'first_search', { tenantId, shop });
  }

  async trialExhausted(tenantId: string, limit: number): Promise<void> {
    const result = await this.prisma.searchUsage.updateMany({
      where: { tenantId, period: 'trial', count: { gte: limit }, exhaustedAt: null },
      data: { exhaustedAt: new Date() },
    });
    if (result.count === 1) logEvent(this.logger, 'trial_exhausted', { tenantId, limit });
  }

  async paidActive(tenantId: string, shop: string, plan: string): Promise<void> {
    const result = await this.prisma.tenant.updateMany({
      where: {
        id: tenantId,
        OR: [{ paidActiveAt: null }, { paidActivePlan: { not: plan } }],
      },
      data: { paidActiveAt: new Date(), paidActivePlan: plan },
    });
    if (result.count === 1) logEvent(this.logger, 'paid_active', { tenantId, shop, plan });
  }
}
