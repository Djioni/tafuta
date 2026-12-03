import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { PLANS, Plan } from './plans';
import { TokenService } from '../shopify-oauth/token.service';
import { LifecycleService } from '../observability/lifecycle.service';

const MUTATION = `
mutation AppSubscriptionCreate($name: String!, $lineItems: [AppSubscriptionLineItemInput!]!, $returnUrl: URL!, $test: Boolean) {
  appSubscriptionCreate(name: $name, lineItems: $lineItems, returnUrl: $returnUrl, test: $test) {
    appSubscription { id status test currentPeriodEnd }
    confirmationUrl
    userErrors { field message }
  }
}`;

const ACTIVE_QUERY = `
{ currentAppInstallation { activeSubscriptions { id name status test currentPeriodEnd } } }`;

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private tokens: TokenService,
    private lifecycle: LifecycleService,
  ) {}

  private get apiVersion() { return this.config.get<string>('SHOPIFY_API_VERSION') || '2026-07'; }
  private get appUrl() { return (this.config.get<string>('SHOPIFY_APP_URL') || '').replace(/\/$/, ''); }

  /**
   * Development stores cannot be charged for real, and Shopify rejects a live
   * charge on them. Test subscriptions behave identically otherwise, so the
   * flag follows the store type rather than being a hardcoded constant that
   * someone forgets to flip before launch.
   */
  private isTestCharge(): boolean {
    const flag = this.config.get<string>('SHOPIFY_BILLING_TEST')?.trim().toLowerCase();
    if (flag !== 'true' && flag !== 'false') {
      throw new ServiceUnavailableException(
        'Billing is disabled until SHOPIFY_BILLING_TEST is explicitly set to true or false',
      );
    }
    return flag === 'true';
  }

  /**
   * Starts a subscription. Shopify will not bill anything until the merchant
   * approves at confirmationUrl, so nothing is recorded as paid here — the
   * plan only changes when the app_subscriptions/update webhook says ACTIVE.
   */
  async startSubscription(shopDomain: string, planId: string) {
    const plan = PLANS[planId];
    if (!plan) throw new BadRequestException(`Unknown plan "${planId}"`);
    if (plan.priceUsd === null) {
      throw new BadRequestException('Enterprise is priced per store — contact sales rather than subscribing here');
    }
    if (plan.priceUsd === 0) {
      throw new BadRequestException('The trial needs no subscription; it is active on install');
    }

    const test = this.isTestCharge();
    // Offline tokens last an hour, so the token is fetched through the
    // refresher rather than read from the row.
    const accessToken = await this.tokens.accessTokenFor(shopDomain);
    const data = await this.graphql(shopDomain, accessToken, MUTATION, {
      name: `Smart Search AI — ${plan.label}`,
      returnUrl: `${this.appUrl}/billing/return?shop=${encodeURIComponent(shopDomain)}&plan=${plan.id}`,
      test,
      lineItems: [{
        plan: {
          appRecurringPricingDetails: {
            price: { amount: plan.priceUsd, currencyCode: 'USD' },
            interval: 'EVERY_30_DAYS',
          },
        },
      }],
    });

    const result = data?.appSubscriptionCreate;
    const errors = result?.userErrors ?? [];
    if (errors.length) {
      throw new BadRequestException(`Shopify rejected the subscription: ${errors.map((e: { message: string }) => e.message).join('; ')}`);
    }
    if (!result?.confirmationUrl) throw new BadRequestException('Shopify returned no confirmation URL');

    const subscription = result.appSubscription;
    if (!subscription?.id) throw new BadRequestException('Shopify returned no subscription record');
    await this.prisma.tenant.update({
      where: { shopDomain },
      data: {
        shopSubscriptionId: subscription.id,
        shopSubscriptionStatus: subscription.status ?? 'PENDING',
        shopSubscriptionPlan: plan.id,
        shopSubscriptionTest: subscription.test ?? test,
        shopSubscriptionCurrentPeriodEnd: dateOrNull(subscription.currentPeriodEnd),
      },
    });

    this.logger.log(`Subscription started for ${shopDomain} on ${plan.id} (test=${test})`);
    return { confirmationUrl: result.confirmationUrl, plan: plan.id, test };
  }

  /**
   * Reads the truth from Shopify rather than trusting the redirect. A merchant
   * who declines still lands on the return URL, so the redirect alone cannot
   * tell an approval from an abandonment.
   */
  async syncPlanFromShopify(shopDomain: string): Promise<string> {
    const accessToken = await this.tokens.accessTokenFor(shopDomain);
    const data = await this.graphql(shopDomain, accessToken, ACTIVE_QUERY, {});
    const subs = data?.currentAppInstallation?.activeSubscriptions ?? [];
    const active = subs.find((s: { status: string }) => s.status === 'ACTIVE');

    const planId = active ? this.planIdFromName(active.name) : 'trial';
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    await this.prisma.tenant.update({
      where: { shopDomain },
      data: active ? {
        plan: planId,
        shopSubscriptionId: active.id,
        shopSubscriptionStatus: active.status,
        shopSubscriptionPlan: planId,
        shopSubscriptionTest: active.test ?? null,
        shopSubscriptionCurrentPeriodEnd: dateOrNull(active.currentPeriodEnd),
      } : {
        plan: 'trial',
        shopSubscriptionId: null,
        shopSubscriptionStatus: null,
        shopSubscriptionPlan: null,
        shopSubscriptionTest: null,
        shopSubscriptionCurrentPeriodEnd: null,
      },
    });
    if (active && tenant) await this.lifecycle.paidActive(tenant.id, shopDomain, planId);
    this.logger.log(`${shopDomain} plan synced to "${planId}"`);
    return planId;
  }

  /** Subscription names are written by us, so the label maps straight back. */
  planIdFromName(name: string): string {
    const match = Object.values(PLANS).find((p: Plan) => name?.toLowerCase().includes(p.label.toLowerCase()));
    return match?.id ?? 'trial';
  }

  private async graphql(shop: string, token: string, query: string, variables: Record<string, unknown>) {
    const response = await fetch(`https://${shop}/admin/api/${this.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw new BadRequestException(`Shopify billing API ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const payload = await response.json();
    if (payload.errors?.length) {
      throw new BadRequestException(`Shopify billing error: ${payload.errors.map((e: { message: string }) => e.message).join('; ')}`);
    }
    return payload.data;
  }
}

function dateOrNull(value: unknown): Date | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
