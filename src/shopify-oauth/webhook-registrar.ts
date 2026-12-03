import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const MUTATION = `
mutation Register($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
    webhookSubscription { id }
    userErrors { field message }
  }
}`;

/**
 * Registers this app's webhooks on a shop right after install.
 *
 * App-specific subscriptions in shopify.app.toml are rejected while
 * use_legacy_install_flow is enabled, and the legacy flow is what this
 * service's OAuth implements — so each shop gets its own subscriptions at
 * install time instead.
 */
@Injectable()
export class WebhookRegistrar {
  private readonly logger = new Logger(WebhookRegistrar.name);

  constructor(private config: ConfigService) {}

  private get apiVersion() { return this.config.get<string>('SHOPIFY_API_VERSION') || '2026-07'; }
  private get appUrl() { return (this.config.get<string>('SHOPIFY_APP_URL') || '').replace(/\/$/, ''); }

  private topics(): { topic: string; path: string }[] {
    return [
      { topic: 'APP_UNINSTALLED', path: '/shopify/webhooks/app/uninstalled' },
      { topic: 'APP_SUBSCRIPTIONS_UPDATE', path: '/shopify/webhooks/app_subscriptions/update' },
    ];
  }

  /**
   * Never throws: a shop that installs successfully must not be turned away
   * because a webhook could not be registered. Failures are logged and can be
   * retried, and Shopify re-sends nothing that was missed in the meantime.
   */
  async registerAll(shop: string, accessToken: string): Promise<void> {
    if (!this.appUrl) {
      this.logger.error('SHOPIFY_APP_URL is not set — skipping webhook registration');
      return;
    }

    for (const { topic, path } of this.topics()) {
      try {
        const data = await this.graphql(shop, accessToken, MUTATION, {
          topic,
          sub: { callbackUrl: `${this.appUrl}${path}`, format: 'JSON' },
        });
        const errs = data?.webhookSubscriptionCreate?.userErrors ?? [];
        // Re-installing a shop re-registers the same topics; Shopify reports
        // that as a taken address rather than succeeding silently.
        const taken = errs.some((e: { message: string }) => /already|taken/i.test(e.message));
        if (errs.length && !taken) {
          this.logger.warn(`${shop}: ${topic} not registered — ${errs.map((e: { message: string }) => e.message).join('; ')}`);
        } else {
          this.logger.log(`${shop}: ${topic} ${taken ? 'already registered' : 'registered'}`);
        }
      } catch (err) {
        this.logger.warn(`${shop}: ${topic} registration failed — ${String(err.message).split('\n')[0]}`);
      }
    }
  }

  private async graphql(shop: string, token: string, query: string, variables: Record<string, unknown>) {
    const res = await fetch(`https://${shop}/admin/api/${this.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 150)}`);
    const payload = await res.json();
    if (payload.errors?.length) throw new Error(payload.errors.map((e: { message: string }) => e.message).join('; '));
    return payload.data;
  }
}
