import { randomUUID } from 'node:crypto';
import {
  BadRequestException, Body, Controller, Get, Post, Query, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { SearchService } from '../search/search.service';
import { ShopifyMcpService } from '../shopify-mcp/shopify-mcp.service';
import { UsageService } from '../billing/usage.service';
import { runWidgetSearch, streamWidgetSearch, WidgetSearchAttribution } from '../widget/widget-search';
import { normaliseStorefrontDomain } from '../shopify/shop-domain';
import { StorefrontActivationDto, StorefrontSearchDto } from './dto/storefront-search.dto';
import { StorefrontRateLimitService } from './storefront-rate-limit.service';
import { StorefrontAuthService } from './storefront-auth.service';
import { LifecycleService } from '../observability/lifecycle.service';

/**
 * The endpoint the theme app extension calls.
 *
 * Product-only retrieval is authenticated by shop domain alone: the block runs
 * in a merchant's storefront where any key would be readable anyway, the shop
 * domain is public, and it only ever selects that shop's own products — which
 * the storefront already shows to everyone. AI search additionally requires a
 * short-lived bearer token minted through the Shopify app proxy, so a direct
 * anonymous request can never spend model quota.
 */
@Controller('storefront')
export class StorefrontController {
  constructor(
    private prisma: PrismaService,
    private search: SearchService,
    private mcp: ShopifyMcpService,
    private usage: UsageService,
    private rateLimit: StorefrontRateLimitService,
    private lifecycle: LifecycleService,
    private auth: StorefrontAuthService,
  ) {}

  /**
   * Session bootstrap, reachable only through the shop's own domain at
   * /apps/smart-search/session: Shopify signs the forwarded query, so a valid
   * signature proves the request came through a real storefront.
   */
  @Get('proxy/session')
  async proxySession(@Query() query: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const shop = this.auth.verifyProxy(query);
    const tenant = await this.resolve(shop);
    res.setHeader('Cache-Control', 'no-store');
    const issued = this.auth.issueToken(tenant.shopDomain!);
    return { token: issued.token, expiresAt: issued.expiresAt };
  }

  @Post('activated')
  async activated(@Body() body: StorefrontActivationDto) {
    const tenant = await this.resolve(body.shop);
    await this.lifecycle.themeBlockActivated(tenant.id, tenant.shopDomain!);
    return { received: true };
  }

  @Post('search')
  async searchJson(@Body() body: StorefrontSearchDto, @Req() req: Request) {
    const ai = body.ai ?? true;
    const attribution = this.authorizeAi(body, req, ai);
    const tenant = await this.resolve(body.shop);
    await this.lifecycle.firstSearch(tenant.id, tenant.shopDomain!);
    if (ai) await this.rateLimit.assertAllowed(tenant.id, clientAddress(req));
    const { envelope, describe } = await runWidgetSearch(
      this.search, this.mcp, this.usage, tenant, body.query, body.limit ?? 6,
      { ai, attribution },
    );
    const message = await describe();
    return message === null ? envelope : { ...envelope, message };
  }

  @Post('search/stream')
  async searchStream(@Body() body: StorefrontSearchDto, @Req() req: Request, @Res() res: Response) {
    const ai = body.ai ?? true;
    const attribution = this.authorizeAi(body, req, ai);
    const tenant = await this.resolve(body.shop);
    await this.lifecycle.firstSearch(tenant.id, tenant.shopDomain!);
    if (ai) await this.rateLimit.assertAllowed(tenant.id, clientAddress(req));
    await streamWidgetSearch(
      this.search, this.mcp, this.usage, res, tenant, body.query, body.limit ?? 6,
      { ai, attribution },
    );
  }

  /**
   * AI costs money per call, so it demands the proxy-minted token; product
   * retrieval stays open as the safe fallback when bootstrap fails. Runs
   * before any tenant, lifecycle or usage work so an anonymous probe costs
   * nothing.
   */
  private authorizeAi(
    body: StorefrontSearchDto, req: Request, ai: boolean,
  ): WidgetSearchAttribution | undefined {
    if (!ai) return undefined;
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new UnauthorizedException('AI search requires a storefront session token');
    const session = this.auth.verifyToken(token);
    if (session.shop !== normaliseStorefrontDomain(body.shop)) {
      throw new UnauthorizedException('Storefront session token does not match this shop');
    }
    return {
      providerUserId: this.auth.providerUserId(session.shop, session.sessionId),
      sessionId: session.sessionId,
      requestId: randomUUID(),
    };
  }

  private async resolve(shop: string) {
    const shopDomain = normaliseStorefrontDomain(shop);
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    // A shop with no tenant has not installed the app; saying so plainly beats
    // a generic 401 the merchant cannot act on.
    if (!tenant) throw new BadRequestException(`No installation found for ${shopDomain}`);
    return tenant;
  }
}

export function clientAddress(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return first?.trim() || req.ip || req.socket?.remoteAddress || 'unknown';
}
