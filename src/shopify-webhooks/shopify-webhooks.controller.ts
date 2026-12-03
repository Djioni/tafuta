import { BadRequestException, Body, Controller, Headers, HttpCode, Logger, Post, UseGuards } from '@nestjs/common';
import { ShopifyWebhooksService } from './shopify-webhooks.service';
import { ShopifyWebhookGuard } from './shopify-webhook.guard';
import { BillingService } from '../billing/billing.service';

/**
 * The three mandatory compliance webhooks every App Store app must implement,
 * plus app/uninstalled.
 *
 * Shopify allows five seconds for the whole request and treats anything
 * outside 2xx as a failure, so each handler acknowledges immediately and does
 * the work in the background. A slow delete would otherwise be retried and
 * repeated.
 */
@Controller('shopify/webhooks')
@UseGuards(ShopifyWebhookGuard)
export class ShopifyWebhooksController {
  private readonly logger = new Logger(ShopifyWebhooksController.name);

  constructor(
    private webhooks: ShopifyWebhooksService,
    private billing: BillingService,
  ) {}

  /**
   * Acknowledging before the work finishes means a failure can no longer reach
   * Shopify, so it has to reach the logs instead — a discarded rejection here
   * is a merchant's data silently surviving a redaction.
   */
  private detach(what: string, shop: string, work: Promise<unknown>) {
    work.catch((err) =>
      this.logger.error(`${what} failed for ${shop}: ${err?.message ?? err}`),
    );
  }

  /**
   * Single endpoint for all three compliance topics.
   *
   * shopify.app.toml declares one URI for the set, and Shopify names the topic
   * in X-Shopify-Topic rather than in the path. The per-topic routes below stay
   * for any shop still configured against them.
   */
  @Post('compliance')
  @HttpCode(200)
  compliance(
    @Headers('x-shopify-topic') topic: string,
    @Headers('x-shopify-triggered-at') triggeredAt: string,
    @Body() payload: Record<string, unknown>,
  ) {
    const shop = shopOf(payload);
    switch (topic) {
      case 'shop/redact':
        this.detach('shop/redact', shop, this.webhooks.redactShop(shop, triggeredAt));
        break;
      case 'customers/redact':
      case 'customers/data_request':
        void this.webhooks.recordCustomerRequest(topic, shop, payload);
        break;
      default:
        // A verified request naming a topic we do not handle is a
        // configuration problem, not an attack — say so rather than 200 it.
        throw new BadRequestException(`Unhandled compliance topic "${topic}"`);
    }
    return { received: true };
  }

  @Post('customers/data_request')
  @HttpCode(200)
  customersDataRequest(@Body() payload: Record<string, unknown>) {
    void this.webhooks.recordCustomerRequest('customers/data_request', shopOf(payload), payload);
    return { received: true };
  }

  @Post('customers/redact')
  @HttpCode(200)
  customersRedact(@Body() payload: Record<string, unknown>) {
    void this.webhooks.recordCustomerRequest('customers/redact', shopOf(payload), payload);
    return { received: true };
  }

  @Post('shop/redact')
  @HttpCode(200)
  shopRedact(
    @Headers('x-shopify-triggered-at') triggeredAt: string,
    @Body() payload: Record<string, unknown>,
  ) {
    // Deliberately not awaited: erasing vectors and rows can outlast Shopify's
    // five-second budget, and a timeout would trigger a retry mid-deletion.
    const shop = shopOf(payload);
    this.detach('shop/redact', shop, this.webhooks.redactShop(shop, triggeredAt));
    return { received: true };
  }

  @Post('app_subscriptions/update')
  @HttpCode(200)
  appSubscriptionsUpdate(
    @Headers('x-shopify-shop-domain') shopHeader: string,
    @Body() payload: Record<string, unknown>,
  ) {
    const sub = (payload?.app_subscription ?? {}) as {
      name?: string;
      status?: string;
      admin_graphql_api_id?: string;
      test?: boolean;
      current_period_end?: string;
    };
    const planId = this.billing.planIdFromName(sub.name ?? '');
    void this.webhooks.applySubscriptionUpdate(shopOfSubscription(payload, shopHeader), sub.name ?? '', sub.status ?? '', planId, {
      id: sub.admin_graphql_api_id,
      test: sub.test,
      currentPeriodEnd: sub.current_period_end,
    });
    return { received: true };
  }

  @Post('app/uninstalled')
  @HttpCode(200)
  appUninstalled(@Body() payload: Record<string, unknown>) {
    const shop = shopOf(payload);
    this.detach('app/uninstalled', shop, this.webhooks.handleUninstall(shop));
    return { received: true };
  }
}

/**
 * Reads the shop from the *signed* payload.
 *
 * The HMAC covers the request body and nothing else, so the
 * X-Shopify-Shop-Domain header is unauthenticated: a captured webhook replayed
 * with a swapped header would have deleted a different merchant's entire
 * dataset. Compliance payloads carry `shop_domain`; the app/uninstalled
 * payload is a Shop object and carries `myshopify_domain`.
 */
export function shopOf(payload: Record<string, unknown>): string {
  const shop = payload?.shop_domain ?? payload?.myshopify_domain;
  if (typeof shop !== 'string' || !shop.trim()) {
    throw new BadRequestException('Webhook payload carries no shop domain');
  }
  return shop.trim().toLowerCase();
}

const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

/**
 * app/subscriptions/update carries no shop in its body — just
 * { app_subscription: {...} } — so the shop comes from the
 * X-Shopify-Shop-Domain header Shopify sends on every delivery. The body
 * stays authoritative where it names a shop; the header is only the
 * fallback for topics whose body cannot name one.
 */
export function shopOfSubscription(payload: Record<string, unknown>, header: unknown): string {
  const fromBody = payload?.shop_domain ?? payload?.myshopify_domain;
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim().toLowerCase();
  if (typeof header === 'string' && SHOP_DOMAIN.test(header.trim())) return header.trim().toLowerCase();
  throw new BadRequestException('Webhook payload carries no shop domain');
}
