import { BadRequestException } from '@nestjs/common';
import { TokenService } from './token.service';

const SHOP = 'acme.myshopify.com';
const NOW = new Date('2026-08-20T12:00:00Z');

describe('TokenService', () => {
  let service: TokenService;
  let prisma: any;
  let fetchMock: jest.Mock;

  const config = { get: jest.fn((k: string) => ({ SHOPIFY_API_KEY: 'cid', SHOPIFY_API_SECRET: 'secret' })[k]) };
  const body = (i = 0) => Object.fromEntries(new URLSearchParams(fetchMock.mock.calls[i][1].body));

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = { tenant: { findUnique: jest.fn(), update: jest.fn().mockResolvedValue({}) } };
    service = new TokenService(config as any, prisma);
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'shpat_new', scope: 'read_products', expires_in: 3600,
                           refresh_token: 'shprt_new', refresh_token_expires_in: 7776000 }),
    });
    global.fetch = fetchMock as never;
  });

  // Without expiring=1 Shopify issues a non-expiring token, which the Admin API
  // now refuses outright on every call.
  it('asks for an expiring token when exchanging the code', async () => {
    await service.exchangeCode(SHOP, 'authcode');
    expect(fetchMock.mock.calls[0][0]).toBe(`https://${SHOP}/admin/oauth/access_token`);
    expect(body()).toEqual({ client_id: 'cid', client_secret: 'secret', code: 'authcode', expiring: '1' });
    expect(fetchMock.mock.calls[0][1].headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  describe('accessTokenFor', () => {
    it('returns the stored token while it is still valid', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_ok', shopRefreshToken: 'shprt_x',
        shopTokenExpiresAt: new Date(NOW.getTime() + 40 * 60 * 1000),
      });
      await expect(service.accessTokenFor(SHOP, NOW)).resolves.toBe('shpat_ok');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    // Refreshing only once expired would let a request start with a token that
    // dies mid-flight.
    it('refreshes early rather than at the last second', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_old', shopRefreshToken: 'shprt_x',
        shopTokenExpiresAt: new Date(NOW.getTime() + 2 * 60 * 1000),
      });
      await expect(service.accessTokenFor(SHOP, NOW)).resolves.toBe('shpat_new');
      expect(body()).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'shprt_x' });
    });

    it('refreshes an already-expired token', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_old', shopRefreshToken: 'shprt_x',
        shopTokenExpiresAt: new Date(NOW.getTime() - 60 * 1000),
      });
      await expect(service.accessTokenFor(SHOP, NOW)).resolves.toBe('shpat_new');
    });

    // The refresh token rotates and the old one dies immediately, so the new
    // one must be written or the next refresh fails.
    it('stores the rotated refresh token and both expiries', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_old', shopRefreshToken: 'shprt_old',
        shopTokenExpiresAt: new Date(NOW.getTime() - 1000),
      });
      await service.accessTokenFor(SHOP, NOW);

      expect(prisma.tenant.update).toHaveBeenCalledWith({
        where: { shopDomain: SHOP },
        data: expect.objectContaining({
          shopAccessToken: 'shpat_new',
          shopRefreshToken: 'shprt_new',
          shopTokenExpiresAt: new Date(NOW.getTime() + 3600 * 1000),
          shopRefreshExpiresAt: new Date(NOW.getTime() + 7776000 * 1000),
        }),
      });
    });

    // A row with no expiry holds a legacy non-expiring token, which the
    // Admin API refuses outright — using it as-is is what the Dev
    // Dashboard flags as deprecated-offline-token calls. Without a refresh
    // token the only path is a reinstall; with one, it refreshes.
    it('refuses to use a legacy token with no expiry as-is', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_legacy', shopRefreshToken: null, shopTokenExpiresAt: null,
      });
      await expect(service.accessTokenFor(SHOP, NOW)).rejects.toThrow(/reinstall/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('refreshes a token whose expiry was never recorded when a refresh token exists', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_legacy', shopRefreshToken: 'shprt_x', shopTokenExpiresAt: null,
      });
      await expect(service.accessTokenFor(SHOP, NOW)).resolves.toBe('shpat_new');
      expect(body()).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'shprt_x' });
    });

    it('asks for a reinstall when the refresh token is missing or expired', async () => {
      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_old', shopRefreshToken: null,
        shopTokenExpiresAt: new Date(NOW.getTime() - 1000),
      });
      await expect(service.accessTokenFor(SHOP, NOW)).rejects.toThrow(/reinstall/);

      prisma.tenant.findUnique.mockResolvedValue({
        shopAccessToken: 'shpat_old', shopRefreshToken: 'shprt_x',
        shopTokenExpiresAt: new Date(NOW.getTime() - 1000),
        shopRefreshExpiresAt: new Date(NOW.getTime() - 1000),
      });
      await expect(service.accessTokenFor(SHOP, NOW)).rejects.toThrow(/reinstall/);
    });

    it('refuses a shop with no installation', async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);
      await expect(service.accessTokenFor(SHOP, NOW)).rejects.toThrow(BadRequestException);
    });
  });
});
