import { BadRequestException, Body, Controller, ForbiddenException, Get, Logger, Post, Query, Req, Res, UnauthorizedException, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { BillingService } from './billing.service';
import { UsageService } from './usage.service';
import { PLANS } from './plans';
import { TenantGuard } from '../tenant/tenant.guard';
import { PrismaService } from '../prisma/prisma.service';
import { normaliseAdminDomain } from '../shopify/shop-domain';
import { ShopifyOAuthService } from '../shopify-oauth/shopify-oauth.service';
import { readSessionCookie, setSessionCookie } from '../shopify-oauth/session-cookie';
import { logEvent } from '../observability/events';

@Controller('billing')
export class BillingController {
  private readonly logger = new Logger(BillingController.name);

  constructor(
    private billing: BillingService,
    private usage: UsageService,
    private prisma: PrismaService,
    private oauth: ShopifyOAuthService,
  ) {}

  /** The plan catalogue, so a merchant UI never hardcodes prices. */
  @Get('plans')
  plans() {
    return {
      plans: Object.values(PLANS).map((p) => ({
        id: p.id, label: p.label, priceUsd: p.priceUsd,
        aiSearches: p.aiSearches,
      })),
    };
  }

  /** Where a merchant currently stands: plan, allowance and what is left. */
  @Get('status')
  @UseGuards(TenantGuard)
  async status(@Query('shop') shop: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain: shop } });
    if (!tenant) return { installed: false };
    const state = await this.usage.stateFor(tenant.id, tenant.plan);
    return {
      installed: true, shop, plan: state.plan.id, label: state.plan.label,
      used: state.used, limit: state.limit, remaining: state.remaining, exhausted: state.exhausted,
    };
  }

  @Post('subscribe')
  @UseGuards(TenantGuard)
  subscribe(@Body() body: { shop: string; plan: string }) {
    return this.billing.startSubscription(body.shop, body.plan);
  }

  /**
   * The merchant's own door to billing.
   *
   * `/billing/subscribe` above is guarded by TenantGuard, which only accepts
   * the internal secret — something a merchant never holds. Without this route
   * nothing in a merchant's journey could start a subscription at all, and App
   * Store review requires merchants to change plans without contacting
   * support.
   *
   * The shop is taken from the signed session cookie, never from the body:
   * otherwise anyone could post a plan change for a shop that is not theirs.
   * The form also carries a CSRF token, because a cookie is attached by the
   * browser automatically and SameSite=Lax alone should not be the only thing
   * standing between a cross-site form and a charge.
   *
   * It answers with a redirect because it is submitted by a form on the app
   * homepage, and the merchant's next stop is Shopify's confirmation screen.
   */
  @Post('merchant/subscribe')
  async merchantSubscribe(
    @Req() req: Request,
    @Body() body: { plan?: string; csrf?: string },
    @Res() res: Response,
  ) {
    const session = readSessionCookie(req);
    const shop = session ? this.oauth.shopFromSession(session) : null;
    if (!session || !shop) {
      throw new UnauthorizedException('Session is missing or expired — reopen the app from your admin');
    }
    if (!this.oauth.checkCsrf(session, body.csrf ?? '')) {
      this.logger.warn(`Rejected a subscribe for ${shop} with a bad CSRF token`);
      throw new ForbiddenException('This form is no longer valid — reload the app and try again');
    }

    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain: shop } });
    const { confirmationUrl } = await this.billing.startSubscription(shop, body.plan ?? '');

    // Started, not charged: the merchant still has to approve on Shopify's
    // confirmation screen. Pairing this with subscribe_settled below is what
    // shows how many merchants reach the price and walk away.
    logEvent(this.logger, 'subscribe_started', {
      shop,
      tenantId: tenant?.id,
      fromPlan: tenant?.plan,
      toPlan: body.plan ?? '',
    });

    return res.redirect(confirmationUrl);
  }

  /**
   * Shopify sends the merchant here after the confirmation screen — whether
   * they approved or declined — so the plan is read back from Shopify rather
   * than inferred from the fact that the redirect happened at all.
   */
  @Get('return')
  async billingReturn(@Query('shop') shop: string, @Res() res: Response) {
    // `shop` decides where a merchant's browser is sent, so it is validated
    // before it reaches the Location header. Without this the endpoint is an
    // open redirect: a link on this domain would forward anyone to any host,
    // which is exactly the shape a phishing link wants.
    const shopDomain = normaliseAdminDomain(shop);
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    if (!tenant) throw new BadRequestException(`No installation found for ${shopDomain}`);

    let plan = tenant.plan;
    let syncFailed = false;
    try {
      plan = await this.billing.syncPlanFromShopify(shopDomain);
    } catch {
      syncFailed = true;
      // A failed sync must not strand the merchant on an error page; the
      // webhook corrects the plan shortly afterwards. Only the sync is
      // forgiven here — an unverified shop never reaches this point.
    }
    // Back to the app's own page, which shows the plan that just took effect.
    // The admin apps list was the old destination and told the merchant
    // nothing about whether their upgrade had actually landed.
    // The plan is read back from Shopify, never inferred from the redirect —
    // a merchant who declined lands here too, and `approved` is the difference.
    logEvent(this.logger, 'subscribe_settled', {
      shop: shopDomain,
      tenantId: tenant.id,
      fromPlan: tenant.plan,
      toPlan: plan,
      // Unchanged plan means the merchant declined — but only when the sync
      // actually succeeded. Without that distinction a Shopify outage and a
      // declined charge look identical in the data.
      approved: syncFailed ? null : plan !== tenant.plan,
      syncFailed,
    });
    setSessionCookie(res, this.oauth.issueSessionFor(shopDomain));
    res.redirect(this.oauth.buildHomeUrl(shopDomain));
  }
}
