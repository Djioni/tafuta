import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';

/**
 * A caller's address, salted and hashed. It is what the public lead endpoints
 * rate-limit on, and it is all that is ever stored — never the address itself.
 */
export function clientKeyFor(config: ConfigService, clientAddress: string): string {
  const salt = config.get<string>('STOREFRONT_RATE_LIMIT_SALT')
    || config.getOrThrow<string>('SHOPIFY_API_SECRET');
  return createHmac('sha256', salt).update(clientAddress || 'unknown').digest('hex');
}

export function positiveIntFrom(config: ConfigService, name: string, fallback: number): number {
  const parsed = Number.parseInt(config.get<string>(name) ?? '', 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function tooManyRequests(message: string) {
  return {
    statusCode: 429,
    error: 'Too Many Requests',
    message,
  };
}
