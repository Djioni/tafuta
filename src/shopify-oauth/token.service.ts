import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

export interface ShopifyTokenResponse {
  access_token: string;
  scope: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
}

// Refresh a little early so a request never starts with a token that expires
// mid-flight.
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

/**
 * Obtains and refreshes Shopify Admin API tokens.
 *
 * Offline tokens now expire after an hour and rotate on refresh. Non-expiring
 * tokens are refused outright for public apps created from April 2026, which is
 * this one — a live subscription call came back "Non-expiring access tokens are
 * no longer accepted for the Admin API".
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {}

  private required(key: string): string {
    const v = this.config.get<string>(key)?.trim();
    if (!v) throw new BadRequestException(`${key} is not configured`);
    return v;
  }

  /** Exchanges an authorization code for an expiring offline token. */
  async exchangeCode(shop: string, code: string): Promise<ShopifyTokenResponse> {
    return this.post(shop, {
      client_id: this.required('SHOPIFY_API_KEY'),
      client_secret: this.required('SHOPIFY_API_SECRET'),
      code,
      // Without this Shopify issues a non-expiring token that the Admin API
      // then refuses on every call.
      expiring: '1',
    });
  }

  /**
   * Returns a usable access token for a shop, refreshing it first if it is
   * expired or about to be. Every Admin API caller goes through this rather
   * than reading the stored token directly.
   */
  async accessTokenFor(shopDomain: string, now = new Date()): Promise<string> {
    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    if (!tenant?.shopAccessToken) throw new BadRequestException(`${shopDomain} has no active installation`);

    const expiresAt = tenant.shopTokenExpiresAt;
    // A row with no recorded expiry holds a legacy non-expiring token, which
    // the Admin API refuses for this app — or an age that cannot be proven.
    // Either way it goes down the refresh path instead of being used as-is.
    const needsRefresh = !expiresAt || expiresAt.getTime() - now.getTime() <= REFRESH_MARGIN_MS;
    if (!needsRefresh) return tenant.shopAccessToken;

    if (!tenant.shopRefreshToken) {
      throw new BadRequestException(`${shopDomain} has an expired token and no refresh token — the merchant must reinstall`);
    }
    if (tenant.shopRefreshExpiresAt && tenant.shopRefreshExpiresAt <= now) {
      throw new BadRequestException(`${shopDomain} refresh token expired — the merchant must reinstall`);
    }

    this.logger.log(`Refreshing the access token for ${shopDomain}`);
    const refreshed = await this.post(shopDomain, {
      client_id: this.required('SHOPIFY_API_KEY'),
      client_secret: this.required('SHOPIFY_API_SECRET'),
      grant_type: 'refresh_token',
      refresh_token: tenant.shopRefreshToken,
    });

    await this.persist(shopDomain, refreshed, now);
    return refreshed.access_token;
  }

  /**
   * Stores a token set. The refresh token rotates on every refresh and the
   * previous one is invalidated immediately, so it must be written even when
   * only the access token appears to have changed.
   */
  async persist(shopDomain: string, token: ShopifyTokenResponse, now = new Date()) {
    return this.prisma.tenant.update({
      where: { shopDomain },
      data: {
        shopAccessToken: token.access_token,
        shopScopes: token.scope,
        shopRefreshToken: token.refresh_token ?? null,
        shopTokenExpiresAt: token.expires_in ? new Date(now.getTime() + token.expires_in * 1000) : null,
        shopRefreshExpiresAt: token.refresh_token_expires_in
          ? new Date(now.getTime() + token.refresh_token_expires_in * 1000)
          : null,
      },
    });
  }

  private async post(shop: string, body: Record<string, string>): Promise<ShopifyTokenResponse> {
    const response = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams(body).toString(),
    });

    if (!response.ok) {
      throw new BadRequestException(
        `Shopify token endpoint ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }
    const payload = await response.json();
    if (!payload?.access_token) throw new BadRequestException('Shopify returned no access token');
    return payload;
  }
}
