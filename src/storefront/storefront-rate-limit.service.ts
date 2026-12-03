import { createHmac } from 'node:crypto';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class StorefrontRateLimitService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async assertAllowed(tenantId: string, clientAddress: string, now = new Date()): Promise<void> {
    const windowStart = new Date(now);
    windowStart.setUTCSeconds(0, 0);
    const clientKey = `client:${this.hash(clientAddress || 'unknown')}`;

    const [shop, client] = await Promise.all([
      this.increment(tenantId, 'shop', windowStart),
      this.increment(tenantId, clientKey, windowStart),
    ]);

    const shopLimit = this.positiveInt('STOREFRONT_AI_PER_MINUTE_PER_SHOP', 120);
    const clientLimit = this.positiveInt('STOREFRONT_AI_PER_MINUTE_PER_CLIENT', 10);
    if (shop.count > shopLimit || client.count > clientLimit) {
      throw new HttpException({
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'Too Many Requests',
        message: 'Too many AI searches. Please retry shortly.',
        retryAfterSeconds: Math.max(1, 60 - now.getUTCSeconds()),
      }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  private increment(tenantId: string, key: string, windowStart: Date) {
    return this.prisma.storefrontRateLimit.upsert({
      where: { tenantId_key_windowStart: { tenantId, key, windowStart } },
      update: { count: { increment: 1 } },
      create: { tenantId, key, windowStart, count: 1 },
    });
  }

  private hash(value: string): string {
    const salt = this.config.get<string>('STOREFRONT_RATE_LIMIT_SALT')
      || this.config.getOrThrow<string>('SHOPIFY_API_SECRET');
    return createHmac('sha256', salt).update(value).digest('hex');
  }

  private positiveInt(name: string, fallback: number): number {
    const parsed = Number.parseInt(this.config.get<string>(name) ?? '', 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
  }
}
