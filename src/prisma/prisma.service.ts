import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 500;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    // Neon scales its compute to zero when idle, so the first connection has to
    // wake it — which can outlast Prisma's connect timeout and produce P1001.
    // Prisma also connects lazily on the first query, so failing here is not
    // fatal: retry a few times, then boot anyway rather than crash the process.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        await this.$connect();
        if (attempt > 1) {
          this.logger.log(`Database connected after ${attempt} attempts`);
        }
        return;
      } catch (err) {
        const reason = String(err.message).split('\n')[0];

        if (attempt === MAX_ATTEMPTS) {
          this.logger.error(
            `Database unreachable after ${MAX_ATTEMPTS} attempts, starting anyway ` +
              `and will reconnect on first query: ${reason}`,
          );
          return;
        }

        const delay = BASE_DELAY_MS * 2 ** (attempt - 1);
        this.logger.warn(
          `Database not reachable (attempt ${attempt}/${MAX_ATTEMPTS}), retrying in ${delay}ms: ${reason}`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
