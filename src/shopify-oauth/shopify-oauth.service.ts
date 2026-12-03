import { BadRequestException, Injectable, Logger, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { normaliseAdminDomain } from '../shopify/shop-domain';
import { logEvent } from '../observability/events';
import { csrfFor, issueSession, issueState, verifyCsrf, verifySession, verifyShopifyHmac, verifyState } from './oauth-crypto';
import { WebhookRegistrar } from './webhook-registrar';
import { TokenService } from './token.service';

// Search runs over Storefront MCP, which needs no token, so the install asks
// only for what it would need to fall back to the Admin API. Requesting less
// improves install conversion and reduces blast radius if the token leaks.
const DEFAULT_SCOPES = 'read_products';

/** Filename of blocks/search-bar.liquid in the theme app extension. */
const APP_BLOCK_HANDLE = 'search-bar';

/**
 * The theme templates worth dropping a merchant into. `search` first because
 * that is where shoppers actually search; `index` is the shop-window placement.
 */
export type ThemeTemplate = 'search' | 'index';

@Injectable()
export class ShopifyOAuthService {
  private readonly logger = new Logger(ShopifyOAuthService.name);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private registrar: WebhookRegistrar,
    private tokens: TokenService,
  ) {}

  private get apiKey() { return this.required('SHOPIFY_API_KEY'); }
  private get apiSecret() { return this.required('SHOPIFY_API_SECRET'); }
  private get appUrl() { return this.required('SHOPIFY_APP_URL').replace(/\/$/, ''); }
  private get scopes() { return this.config.get<string>('SHOPIFY_SCOPES') || DEFAULT_SCOPES; }

  /**
   * ConfigService.getOrThrow only rejects an *undefined* key, so a variable
   * present but blank — the usual shape of a half-finished deploy — passed
   * straight through and produced an authorize URL with an empty client_id.
   * Merchants got a broken Shopify page instead of an error anyone would see.
   */
  private required(key: string): string {
    const value = this.config.get<string>(key)?.trim();
    if (!value) {
      throw new ServiceUnavailableException(
        `${key} is not configured — the Shopify app cannot complete an install`,
      );
    }
    return value;
  }

  /**
   * The app's own homepage for a shop, which is where an install has to end:
   * review checks that the merchant lands on the app's UI, and a redirect
   * anywhere else — even a useful one like the theme editor — is reported as
   * "did not redirect to the app". AppEntryController serves the page and
   * sends the merchant on to the theme editor from there.
   */
  buildHomeUrl(shopInput: string): string {
    const shop = normaliseAdminDomain(shopInput);
    // No credential here. The redirect out of our own callback carries no
    // Shopify HMAC, so the caller sets a session cookie on the same response;
    // putting the session in this URL instead would copy it into browser
    // history and into every log that records a request line.
    return `${this.appUrl}/?shop=${encodeURIComponent(shop)}`;
  }

  /** Mints a fresh session for a merchant already proven to own `shop`. */
  issueSessionFor(shopInput: string, nowMs = Date.now()): string {
    return issueSession(normaliseAdminDomain(shopInput), this.apiSecret, nowMs);
  }

  /** The shop a session token is good for, or null. */
  shopFromSession(token: string, nowMs = Date.now()): string | null {
    return verifySession(token, this.apiSecret, nowMs);
  }

  /** True when Shopify itself signed this request to the app URL. */
  requestIsFromShopify(query: Record<string, string | string[] | undefined>): boolean {
    return verifyShopifyHmac(query, this.apiSecret);
  }

  /** Form token proving a submission came from a page we rendered. */
  csrfToken(session: string): string {
    return csrfFor(session, this.apiSecret);
  }

  checkCsrf(session: string, token: string): boolean {
    return verifyCsrf(session, token, this.apiSecret);
  }

  /**
   * Where a merchant lands once the install completes.
   *
   * The whole product is a theme block, so the useful destination is the theme
   * editor with that block queued for insertion — Shopify's documented
   * post-install deep link — rather than the admin apps list, which strands the
   * merchant with nothing to click. `addAppBlockId` takes {api_key}/{handle},
   * where the handle is the block's Liquid filename.
   *
   * Which template matters more than it looks. Shoppers reach search from the
   * theme's own search field, which lands on /search — so a bar that exists
   * only on the home page is a bar most shoppers never meet, and the app looks
   * inert to the merchant who installed it. The block targets "section" and can
   * sit on any template; this link is the only thing deciding where the
   * merchant is dropped, so it defaults to `search`.
   */
  buildPostInstallUrl(shopInput: string, template: ThemeTemplate = 'search'): string {
    const shop = normaliseAdminDomain(shopInput);
    const params = new URLSearchParams({
      template,
      addAppBlockId: `${this.apiKey}/${APP_BLOCK_HANDLE}`,
      target: 'newAppsSection',
    });
    return `https://${shop}/admin/themes/current/editor?${params.toString()}`;
  }

  /** Where a merchant is sent to authorise the app. */
  buildInstallUrl(shopInput: string, nowMs = Date.now()): string {
    // Rejects anything that is not *.myshopify.com, so the redirect cannot be
    // pointed at an arbitrary host.
    const shop = normaliseAdminDomain(shopInput);
    const state = issueState(shop, this.apiSecret, nowMs);

    const params = new URLSearchParams({
      client_id: this.apiKey,
      scope: this.scopes,
      redirect_uri: `${this.appUrl}/shopify/oauth/callback`,
      state,
    });

    return `https://${shop}/admin/oauth/authorize?${params.toString()}`;
  }

  /**
   * Completes the install: verifies the callback is genuinely from Shopify and
   * genuinely ours, exchanges the code for a token, and records the tenant.
   */
  async handleCallback(query: Record<string, string | string[] | undefined>, nowMs = Date.now()) {
    const startedAt = Date.now();
    const shopParam = typeof query.shop === 'string' ? query.shop : '';
    const code = typeof query.code === 'string' ? query.code : '';
    const state = typeof query.state === 'string' ? query.state : '';

    if (!shopParam || !code) throw new BadRequestException('Missing shop or code');

    // Order matters: prove the request is from Shopify before trusting any of
    // its parameters, including the shop it names.
    if (!verifyShopifyHmac(query, this.apiSecret)) {
      this.logger.warn('Rejected an OAuth callback with an invalid HMAC');
      throw new UnauthorizedException('Invalid HMAC');
    }

    const shop = normaliseAdminDomain(shopParam);

    if (!verifyState(state, shop, this.apiSecret, nowMs)) {
      this.logger.warn(`Rejected an OAuth callback with a stale or forged state for ${shop}`);
      throw new UnauthorizedException('Invalid or expired state');
    }

    const token = await this.tokens.exchangeCode(shop, code);
    // Read before the upsert: afterwards every shop looks like an existing one.
    const existingBefore = Boolean(
      await this.prisma.tenant.findUnique({ where: { shopDomain: shop }, select: { installedAt: true } }),
    );
    const tenant = await this.upsertTenant(shop, token.access_token, token.scope, nowMs);
    // Records the refresh token and both expiries; the access token above is
    // only good for an hour.
    await this.tokens.persist(shop, token, new Date(nowMs));

    // Not awaited: the merchant should land in their admin immediately, and a
    // webhook that fails to register must not fail the install. `void` alone
    // would leave a rejection unhandled and could take the process down, so
    // the failure is caught here as well as inside the registrar.
    this.registrar.registerAll(shop, token.access_token).catch((err) => {
      this.logger.warn(`Webhook registration failed for ${shop}: ${String(err?.message).split('\n')[0]}`);
    });

    logEvent(this.logger, 'install', {
      shop,
      tenantId: tenant.id,
      plan: tenant.plan,
      scopes: token.scope,
      // A reinstall is the interesting case: the merchant left and came back,
      // and it is also the path that has to re-register webhooks and re-grant
      // a token, so an install failure that only affects reinstalls is
      // otherwise invisible.
      reinstall: existingBefore,
      durationMs: Date.now() - startedAt,
    });
    return tenant;
  }

  /**
   * One tenant per shop. Reinstalls and scope changes update the existing
   * tenant rather than creating a second one, which would orphan the
   * merchant's settings and their embedded widget key.
   */
  private async upsertTenant(shop: string, accessToken: string, scope: string, nowMs: number) {
    const installedAt = new Date(nowMs);

    return this.prisma.tenant.upsert({
      where: { shopDomain: shop },
      update: { shopAccessToken: accessToken, shopScopes: scope, installedAt },
      create: {
        name: shop.replace(/\.myshopify\.com$/, ''),
        shopDomain: shop,
        platform: 'shopify',
        apiKey: `sk_${randomBytes(24).toString('hex')}`,
        shopAccessToken: accessToken,
        shopScopes: scope,
        installedAt,
      },
    });
  }
}
