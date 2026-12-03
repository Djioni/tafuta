import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const PROXY_MAX_AGE_SECONDS = 300;
const TOKEN_TTL_SECONDS = 600;
// Domain-separates the token MAC key from every other use of the Shopify
// secret, so a proxy signature can never double as a storefront token.
const TOKEN_KEY_LABEL = 'smart-search-storefront-token-v1';
const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i;

type ProxyValue = string | string[];

export interface IssuedStorefrontToken {
  token: string;
  sessionId: string;
  expiresAt: string;
}

export interface StorefrontSession {
  shop: string;
  sessionId: string;
}

@Injectable()
export class StorefrontAuthService {
  private readonly shopifySecret: string;
  private readonly tokenKey: Buffer;
  private readonly pseudonymSalt: string;

  constructor(private readonly config: ConfigService) {
    this.shopifySecret = this.config.getOrThrow<string>('SHOPIFY_API_SECRET');
    this.tokenKey = createHmac('sha256', this.shopifySecret).update(TOKEN_KEY_LABEL).digest();
    this.pseudonymSalt = this.config.get<string>('STOREFRONT_RATE_LIMIT_SALT') ?? this.shopifySecret;
  }

  verifyProxy(query: Record<string, unknown>, now = new Date()): string {
    const provided = typeof query.signature === 'string' ? query.signature : '';
    const parameters: Record<string, ProxyValue> = {};

    for (const [key, value] of Object.entries(query)) {
      if (key === 'signature') continue;
      if (typeof value === 'string') parameters[key] = value;
      else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        parameters[key] = value;
      } else {
        throw new UnauthorizedException('Invalid Shopify app proxy request');
      }
    }

    const message = Object.keys(parameters)
      .sort()
      .map((key) => `${key}=${Array.isArray(parameters[key]) ? parameters[key].join(',') : parameters[key]}`)
      .join('');
    const expected = createHmac('sha256', this.shopifySecret).update(message).digest('hex');
    if (!this.equalHex(provided, expected)) {
      throw new UnauthorizedException('Invalid Shopify app proxy signature');
    }

    const timestamp = Number(parameters.timestamp);
    const ageSeconds = Math.abs(now.getTime() / 1000 - timestamp);
    if (!Number.isFinite(timestamp) || ageSeconds > PROXY_MAX_AGE_SECONDS) {
      throw new UnauthorizedException('Expired Shopify app proxy request');
    }

    const shop = typeof parameters.shop === 'string' ? parameters.shop.toLowerCase() : '';
    if (!SHOP_DOMAIN.test(shop)) throw new UnauthorizedException('Invalid Shopify shop');
    return shop;
  }

  issueToken(shop: string, now = new Date()): IssuedStorefrontToken {
    const sessionId = randomUUID();
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + TOKEN_TTL_SECONDS;
    const payload = Buffer.from(JSON.stringify({ v: 1, shop, sid: sessionId, iat, exp }))
      .toString('base64url');
    const mac = createHmac('sha256', this.tokenKey).update(payload).digest('base64url');
    return {
      token: `${payload}.${mac}`,
      sessionId,
      expiresAt: new Date(exp * 1000).toISOString(),
    };
  }

  verifyToken(token: string, now = new Date()): StorefrontSession {
    const [payload, mac, ...rest] = token.split('.');
    if (!payload || !mac || rest.length > 0) {
      throw new UnauthorizedException('Invalid storefront token');
    }
    const expected = createHmac('sha256', this.tokenKey).update(payload).digest();
    const provided = Buffer.from(mac, 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new UnauthorizedException('Invalid storefront token');
    }

    let claims: { v?: unknown; shop?: unknown; sid?: unknown; exp?: unknown };
    try {
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    } catch {
      throw new UnauthorizedException('Invalid storefront token');
    }
    const { v, shop, sid, exp } = claims;
    if (v !== 1 || typeof sid !== 'string' || sid.length === 0) {
      throw new UnauthorizedException('Invalid storefront token');
    }
    if (typeof shop !== 'string' || !SHOP_DOMAIN.test(shop)) {
      throw new UnauthorizedException('Invalid storefront token');
    }
    if (typeof exp !== 'number' || !Number.isFinite(exp) || now.getTime() / 1000 > exp) {
      throw new UnauthorizedException('Expired storefront token');
    }
    return { shop: shop.toLowerCase(), sessionId: sid };
  }

  providerUserId(shop: string, sessionId: string): string {
    // Pseudonymous and provider-safe: neither the shop nor the session is
    // recoverable from the identifier DeepSeek sees.
    const digest = createHmac('sha256', this.pseudonymSalt)
      .update(`${shop}:${sessionId}`)
      .digest('hex');
    return `ss_${digest.slice(0, 48)}`;
  }

  private equalHex(left: string, right: string): boolean {
    if (!/^[a-f0-9]{64}$/i.test(left)) return false;
    const a = Buffer.from(left, 'hex');
    const b = Buffer.from(right, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
