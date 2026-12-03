import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { StorefrontAuthService } from './storefront-auth.service';

const SECRET = 'shopify-secret';
const SALT = 'rate-limit-salt';
const NOW = new Date('2026-09-03T12:00:00.000Z');
const SHOP = 'merchant-store.myshopify.com';

function signature(query: Record<string, string | string[]>): string {
  const message = Object.keys(query)
    .sort()
    .map((key) => `${key}=${Array.isArray(query[key]) ? query[key].join(',') : query[key]}`)
    .join('');
  return createHmac('sha256', SECRET).update(message).digest('hex');
}

describe('StorefrontAuthService', () => {
  let service: StorefrontAuthService;

  beforeEach(() => {
    service = new StorefrontAuthService({
      getOrThrow: jest.fn((name: string) => {
        if (name === 'SHOPIFY_API_SECRET') return SECRET;
        throw new Error(`missing ${name}`);
      }),
      get: jest.fn((name: string) => name === 'STOREFRONT_RATE_LIMIT_SALT' ? SALT : undefined),
    } as any);
  });

  describe('Shopify app proxy verification', () => {
    function signed(overrides: Record<string, string | string[]> = {}) {
      const query: Record<string, string | string[]> = {
        extra: ['one', 'two'],
        logged_in_customer_id: '',
        path_prefix: '/apps/smart-search',
        shop: SHOP,
        timestamp: String(NOW.getTime() / 1000),
        ...overrides,
      };
      return { ...query, signature: signature(query) };
    }

    it('accepts Shopify canonical signatures including duplicate parameters', () => {
      const query = signed();
      expect(service.verifyProxy(query, NOW)).toBe(SHOP);
      expect(query).toHaveProperty('signature');
    });

    it.each([
      ['tampered parameter', () => ({ ...signed(), shop: 'other.myshopify.com' })],
      ['malformed signature', () => ({ ...signed(), signature: 'not-hex' })],
      ['missing signature', () => {
        const { signature: _signature, ...query } = signed();
        return query;
      }],
      ['stale timestamp', () => signed({ timestamp: String(NOW.getTime() / 1000 - 301) })],
      ['future timestamp', () => signed({ timestamp: String(NOW.getTime() / 1000 + 301) })],
      ['invalid shop', () => signed({ shop: 'merchant.example.com' })],
    ])('rejects a %s', (_label, makeQuery) => {
      expect(() => service.verifyProxy(makeQuery(), NOW)).toThrow(UnauthorizedException);
    });
  });

  describe('short-lived storefront tokens', () => {
    function forge(payload: object): string {
      const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
      const key = createHmac('sha256', SECRET)
        .update('smart-search-storefront-token-v1')
        .digest();
      const mac = createHmac('sha256', key).update(encoded).digest('base64url');
      return `${encoded}.${mac}`;
    }

    it('round-trips a shop and random pseudonymous session for ten minutes', () => {
      const issued = service.issueToken(SHOP, NOW);
      expect(issued.expiresAt).toBe('2026-09-03T12:10:00.000Z');
      expect(service.verifyToken(issued.token, NOW)).toEqual({
        shop: SHOP,
        sessionId: issued.sessionId,
      });

      const payload = JSON.parse(Buffer.from(issued.token.split('.')[0], 'base64url').toString());
      expect(payload).toEqual(expect.objectContaining({ v: 1, shop: SHOP, sid: issued.sessionId }));
      expect(JSON.stringify(payload)).not.toContain(SECRET);
      expect(JSON.stringify(payload)).not.toContain(SALT);
      expect(payload).not.toHaveProperty('customerId');
      expect(payload).not.toHaveProperty('ip');
      expect(payload).not.toHaveProperty('email');
    });

    it('creates a different session for each token', () => {
      expect(service.issueToken(SHOP, NOW).sessionId)
        .not.toBe(service.issueToken(SHOP, NOW).sessionId);
    });

    it.each([
      ['expired token', () => service.verifyToken(service.issueToken(SHOP, NOW).token, new Date('2026-09-03T12:10:01Z'))],
      ['tampered token', () => {
        // Tamper with the MAC's first character: its last one carries 2 ignored padding
        // bits in base64url, so swapping a↔b there can decode to the same bytes.
        const [payload, mac] = service.issueToken(SHOP, NOW).token.split('.');
        return service.verifyToken(`${payload}.${mac.startsWith('A') ? 'B' : 'A'}${mac.slice(1)}`, NOW);
      }],
      ['malformed token', () => service.verifyToken('not-a-token', NOW)],
      ['unsupported version', () => service.verifyToken(forge({
        v: 2, shop: SHOP, sid: '74dd8908-68b3-4f2a-9349-c6a5b80a5842',
        iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + 600,
      }), NOW)],
      ['invalid shop', () => service.verifyToken(forge({
        v: 1, shop: 'merchant.example.com', sid: '74dd8908-68b3-4f2a-9349-c6a5b80a5842',
        iat: NOW.getTime() / 1000, exp: NOW.getTime() / 1000 + 600,
      }), NOW)],
    ])('rejects an %s', (_label, verify) => {
      expect(verify).toThrow(UnauthorizedException);
    });

    it('derives a stable DeepSeek-safe pseudonym without exposing its inputs', () => {
      const sessionId = '74dd8908-68b3-4f2a-9349-c6a5b80a5842';
      const first = service.providerUserId(SHOP, sessionId);
      const second = service.providerUserId(SHOP, sessionId);
      expect(first).toBe(second);
      expect(first).toMatch(/^ss_[a-f0-9]{48}$/);
      expect(first).not.toContain(SHOP);
      expect(first).not.toContain(sessionId);
      expect(service.providerUserId(SHOP, `${sessionId}x`)).not.toBe(first);
    });
  });
});
