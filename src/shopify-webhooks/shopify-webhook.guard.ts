import { CanActivate, ExecutionContext, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { verifyWebhookHmac } from '../shopify-oauth/oauth-crypto';

/**
 * Every Shopify webhook must be verified before it is acted on — these
 * endpoints delete a merchant's entire dataset, so an unverified caller could
 * wipe any shop by naming it.
 */
// Shopify stamps x-shopify-triggered-at when the event fires and does NOT
// restamp it on retry, while it retries a failed delivery 8 times across four
// hours. Any window shorter than that span therefore rejects every retry of a
// delivery that failed once — HMAC-valid Shopify webhooks answered with 401,
// which is what production logs showed on 23-24 Aug 2026. The window still
// bounds replay of a captured delivery, and ShopifyWebhooksService separately
// refuses to erase a shop that reinstalled after the trigger.
const MAX_WEBHOOK_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

@Injectable()
export class ShopifyWebhookGuard implements CanActivate {
  private readonly logger = new Logger(ShopifyWebhookGuard.name);

  constructor(private config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const secret = this.config.get<string>('SHOPIFY_API_SECRET')?.trim();

    if (!secret) {
      // Fail closed: without the secret no signature can be checked, and
      // accepting the request would mean acting on an unverified deletion.
      this.logger.error('SHOPIFY_API_SECRET is not set — refusing all webhooks');
      throw new UnauthorizedException('Webhook verification unavailable');
    }

    const valid = verifyWebhookHmac(
      request.rawBody,
      request.headers['x-shopify-hmac-sha256'],
      secret,
    );

    if (!valid) {
      this.logger.warn(`Rejected an unverified webhook for ${request.headers['x-shopify-shop-domain'] ?? 'unknown shop'}`);
      throw new UnauthorizedException('Invalid webhook signature');
    }

    // A signature stays valid forever, so a captured webhook could otherwise be
    // replayed indefinitely. The window is sized to outlast Shopify's retry
    // schedule rather than just the first delivery — see MAX_WEBHOOK_AGE_MS.
    if (!this.isFresh(request.headers['x-shopify-triggered-at'])) {
      this.logger.warn('Rejected a webhook whose trigger time is missing or stale');
      throw new UnauthorizedException('Webhook is stale');
    }

    return true;
  }

  private isFresh(triggeredAt: unknown, nowMs = Date.now()): boolean {
    if (typeof triggeredAt !== 'string') return false;
    const stamped = Date.parse(triggeredAt);
    if (!Number.isFinite(stamped)) return false;

    const age = nowMs - stamped;
    // Tolerates clock skew in both directions; the upper bound outlasts
    // Shopify's full retry schedule.
    return age > -MAX_CLOCK_SKEW_MS && age < MAX_WEBHOOK_AGE_MS;
  }
}
