import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { logEvent } from '../observability/events';
import { DemoRequestDto } from './demo-request.dto';
import { clientKeyFor, positiveIntFrom, tooManyRequests } from './client-key';

export interface DemoAccess {
  storeUrl: string;
  password: string;
}

/**
 * Hands out the demo store's URL and storefront password in exchange for a
 * contact. The store is password-protected on Shopify's side and every AI
 * answer there is billed to us, so access is never linked from a public
 * page: a caller has to leave an email, and each connection is capped.
 */
@Injectable()
export class DemoAccessService {
  private readonly logger = new Logger(DemoAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async request(dto: DemoRequestDto, clientAddress: string, now = new Date()): Promise<DemoAccess> {
    const access = this.configuredAccess();

    // A filled honeypot is a bot. Answer as if it worked so it learns nothing,
    // but keep neither the row nor the password out of our hands.
    if (dto.website) {
      logEvent(this.logger, 'demo_request_rejected', { reason: 'honeypot' });
      return { storeUrl: access.storeUrl, password: '' };
    }

    const clientKey = clientKeyFor(this.config, clientAddress);
    const windowStart = new Date(now.getTime() - 60 * 60_000);
    const recent = await this.prisma.demoRequest.count({
      where: { clientKey, createdAt: { gte: windowStart } },
    });
    const limit = positiveIntFrom(this.config, 'DEMO_REQUESTS_PER_HOUR_PER_CLIENT', 3);
    if (recent >= limit) {
      logEvent(this.logger, 'demo_request_rejected', { reason: 'rate_limited', clientKey });
      throw new HttpException(
        tooManyRequests('Too many demo requests from this connection. Please try again in an hour.'),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const row = await this.prisma.demoRequest.create({
      data: {
        email: dto.email.trim().toLowerCase(),
        name: dto.name?.trim() || null,
        shopDomain: dto.shop?.trim().toLowerCase() || null,
        clientKey,
        source: 'demo',
      },
    });
    // The email is the lead, so it goes in the log on purpose — this is the
    // only place the owner sees who asked. Nothing else identifying is kept.
    logEvent(this.logger, 'demo_requested', {
      leadId: row.id, email: row.email, shop: row.shopDomain ?? undefined, clientKey,
    });
    return access;
  }

  private configuredAccess(): DemoAccess {
    const storeUrl = this.config.get<string>('DEMO_STORE_URL')?.trim();
    const password = this.config.get<string>('DEMO_STORE_PASSWORD')?.trim();
    if (!storeUrl || !password) {
      // Loud rather than a silent "we'll email you": an unconfigured demo is
      // a deployment mistake, and the landing page tells the visitor to
      // write in, which is the right fallback for a person.
      throw new ServiceUnavailableException('Demo access is not configured on this deployment.');
    }
    return { storeUrl, password };
  }
}
