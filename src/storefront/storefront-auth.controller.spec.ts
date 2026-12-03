import { createHmac } from 'node:crypto';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { StorefrontController } from './storefront.controller';
import { StorefrontAuthService } from './storefront-auth.service';
import { runWidgetSearch, streamWidgetSearch } from '../widget/widget-search';

jest.mock('../widget/widget-search', () => ({
  runWidgetSearch: jest.fn(),
  streamWidgetSearch: jest.fn(),
}));

const SECRET = 'shopify-secret';
const SHOP = 'merchant-store.myshopify.com';

function proxySignature(query: Record<string, string | string[]>): string {
  const message = Object.keys(query)
    .sort()
    .map((key) => `${key}=${Array.isArray(query[key]) ? query[key].join(',') : query[key]}`)
    .join('');
  return createHmac('sha256', SECRET).update(message).digest('hex');
}

function signedProxyQuery(overrides: Record<string, string> = {}) {
  const query: Record<string, string | string[]> = {
    logged_in_customer_id: '',
    path_prefix: '/apps/smart-search',
    shop: SHOP,
    timestamp: String(Math.floor(Date.now() / 1000)),
    ...overrides,
  };
  return { ...query, signature: proxySignature(query) };
}

describe('storefront proxy session and AI authorization', () => {
  let controller: StorefrontController;
  let auth: StorefrontAuthService;
  let prisma: any;
  let rateLimit: any;
  let lifecycle: any;
  let usage: any;

  beforeEach(() => {
    jest.mocked(runWidgetSearch).mockResolvedValue({
      products: [],
      envelope: { success: true, products: [] },
      describe: jest.fn().mockResolvedValue(null),
    } as any);
    jest.mocked(streamWidgetSearch).mockResolvedValue(undefined as never);
    auth = new StorefrontAuthService({
      getOrThrow: jest.fn(() => SECRET),
      get: jest.fn(() => undefined),
    } as any);
    prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ id: 'tenant-1', shopDomain: SHOP, plan: 'starter' }),
      },
    };
    rateLimit = { assertAllowed: jest.fn().mockResolvedValue(undefined) };
    lifecycle = { firstSearch: jest.fn().mockResolvedValue(undefined), themeBlockActivated: jest.fn() };
    usage = {};
    controller = new StorefrontController(
      prisma, {} as any, {} as any, usage, rateLimit, lifecycle, auth,
    );
  });

  function request(token?: string) {
    return {
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ip: '203.0.113.7',
      socket: {},
    } as any;
  }

  describe('GET /storefront/proxy/session', () => {
    it('issues a verifiable short-lived token for an installed shop', async () => {
      const res = { setHeader: jest.fn() } as any;
      const session = await controller.proxySession(signedProxyQuery(), res);
      expect(session.expiresAt).toEqual(expect.any(String));
      expect(auth.verifyToken(session.token).shop).toBe(SHOP);
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    });

    it.each([
      ['tampered signature', () => ({ ...signedProxyQuery(), shop: 'other.myshopify.com' })],
      ['stale timestamp', () => signedProxyQuery({ timestamp: String(Math.floor(Date.now() / 1000) - 301) })],
    ])('rejects a proxy request with a %s', async (_label, makeQuery) => {
      const res = { setHeader: jest.fn() } as any;
      await expect(controller.proxySession(makeQuery(), res)).rejects.toThrow(UnauthorizedException);
    });

    it('refuses a shop that never installed the app', async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);
      const res = { setHeader: jest.fn() } as any;
      await expect(controller.proxySession(signedProxyQuery(), res))
        .rejects.toThrow(BadRequestException);
    });
  });

  describe('AI search authorization', () => {
    it('rejects ai search without a bearer token before any usage or model work', async () => {
      await expect(controller.searchJson({ shop: SHOP, query: 'warm boots' } as any, request()))
        .rejects.toThrow(UnauthorizedException);
      expect(lifecycle.firstSearch).not.toHaveBeenCalled();
      expect(rateLimit.assertAllowed).not.toHaveBeenCalled();
      expect(runWidgetSearch).not.toHaveBeenCalled();
    });

    it('rejects a valid token presented for a different shop', async () => {
      const { token } = auth.issueToken('other-store.myshopify.com');
      await expect(controller.searchJson({ shop: SHOP, query: 'warm boots' } as any, request(token)))
        .rejects.toThrow(UnauthorizedException);
      expect(runWidgetSearch).not.toHaveBeenCalled();
    });

    it('permits ai search with a matching token and passes pseudonymous attribution', async () => {
      const { token, sessionId } = auth.issueToken(SHOP);
      await controller.searchJson({ shop: SHOP, query: 'warm boots' } as any, request(token));
      expect(runWidgetSearch).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), expect.anything(), expect.anything(),
        'warm boots', 6,
        expect.objectContaining({
          ai: true,
          attribution: expect.objectContaining({
            providerUserId: auth.providerUserId(SHOP, sessionId),
            sessionId,
            requestId: expect.any(String),
          }),
        }),
      );
    });

    it('keeps product-only search available without a token', async () => {
      await controller.searchJson({ shop: SHOP, query: 'warm boots', ai: false } as any, request());
      expect(runWidgetSearch).toHaveBeenCalledWith(
        expect.anything(), expect.anything(), expect.anything(), expect.anything(),
        'warm boots', 6,
        expect.objectContaining({ ai: false }),
      );
      expect(rateLimit.assertAllowed).not.toHaveBeenCalled();
    });

    it('applies the same bearer rule to the streaming route', async () => {
      const res = { setHeader: jest.fn(), once: jest.fn(), write: jest.fn(), end: jest.fn() } as any;
      await expect(controller.searchStream({ shop: SHOP, query: 'warm boots' } as any, request(), res))
        .rejects.toThrow(UnauthorizedException);
      expect(streamWidgetSearch).not.toHaveBeenCalled();
    });
  });
});
