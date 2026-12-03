import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PineconeService } from '../pinecone/pinecone.service';
import { logEvent } from '../observability/events';
import { LifecycleService } from '../observability/lifecycle.service';

export interface SubscriptionUpdateDetails {
  id?: string;
  test?: boolean;
  currentPeriodEnd?: string;
}

@Injectable()
export class ShopifyWebhooksService {
  private readonly logger = new Logger(ShopifyWebhooksService.name);

  constructor(
    private prisma: PrismaService,
    private pinecone: PineconeService,
    private lifecycle: LifecycleService,
  ) {}

  /**
   * Sent 48 hours after a merchant uninstalls. Everything held for that shop
   * has to go: the indexed vectors, the catalog rows, the jobs, and the tenant
   * itself, including the Shopify access token.
   */
  async redactShop(shopDomain: string, triggeredAt?: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    if (!tenant) {
      this.logger.log(`shop/redact for ${shopDomain}: nothing stored`);
      return;
    }

    // The guard admits a delivery for as long as Shopify may retry it, which
    // leaves a captured redact replayable across that span. A merchant who
    // uninstalled and reinstalled inside it would otherwise have their live
    // data erased by a webhook that refers to the previous install.
    const stamped = triggeredAt ? Date.parse(triggeredAt) : NaN;
    if (
      tenant.installedAt &&
      Number.isFinite(stamped) &&
      tenant.installedAt.getTime() > stamped
    ) {
      this.logger.warn(
        `Ignoring shop/redact for ${shopDomain}: it predates the current install`,
      );
      return;
    }

    // Vectors first: a failure here would otherwise leave orphans in Pinecone
    // with no tenant row left to find them by.
    try {
      await this.pinecone.deleteNamespace(tenant.id);
    } catch (err) {
      this.logger.error(`Failed to delete Pinecone namespace for ${shopDomain}: ${err.message}`);
      throw err;
    }

    await this.prisma.$transaction([
      this.prisma.product.deleteMany({ where: { tenantId: tenant.id } }),
      this.prisma.catalogJob.deleteMany({ where: { tenantId: tenant.id } }),
      this.prisma.tenant.delete({ where: { id: tenant.id } }),
    ]);

    this.logger.log(`shop/redact complete for ${shopDomain}`);
  }

  /**
   * The app never requests customer or order scopes, so it holds no personal
   * data to return or erase. Shopify still requires the endpoints to exist and
   * to acknowledge, and the request is recorded so the answer is auditable.
   */
  async recordCustomerRequest(topic: string, shopDomain: string, payload: unknown) {
    this.logger.log(
      `${topic} for ${shopDomain}: no customer data held (app requests no customer scopes) — payload ${JSON.stringify(payload).slice(0, 200)}`,
    );
  }

  /**
   * Shopify is the authority on what a merchant is paying for. Anything other
   * than ACTIVE — declined, cancelled, expired, frozen — drops the tenant back
   * to the trial allowance rather than leaving a paid plan they no longer have.
   */
  async applySubscriptionUpdate(
    shopDomain: string,
    name: string,
    status: string,
    planId: string,
    details: SubscriptionUpdateDetails = {},
  ) {
    const plan = status === 'ACTIVE' ? planId : 'trial';
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    const result = await this.prisma.tenant.updateMany({
      where: { shopDomain },
      data: {
        plan,
        shopSubscriptionId: details.id ?? null,
        shopSubscriptionStatus: status,
        shopSubscriptionPlan: planId,
        shopSubscriptionTest: details.test ?? null,
        shopSubscriptionCurrentPeriodEnd: parseWebhookDate(details.currentPeriodEnd),
      },
    });
    if (status === 'ACTIVE' && tenant && result.count === 1) {
      await this.lifecycle.paidActive(tenant.id, shopDomain, planId);
    }
    this.logger.log(
      `app_subscriptions/update for ${shopDomain}: "${name}" is ${status} → plan="${plan}" (${result.count} tenant)`,
    );
    return plan;
  }

  /**
   * Uninstall revokes the access token immediately. The tenant is kept until
   * shop/redact arrives 48 hours later, so a merchant who reinstalls in the
   * meantime keeps their settings and their embedded widget key.
   */
  async handleUninstall(shopDomain: string) {
    const result = await this.prisma.tenant.updateMany({
      where: { shopDomain },
      data: { shopAccessToken: null, installedAt: null },
    });
    // count 0 means Shopify told us about an uninstall for a shop we have no
    // row for — worth being able to count rather than read past in a tail.
    logEvent(this.logger, 'uninstall', { shop: shopDomain, tenants: result.count });
  }
}

function parseWebhookDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
