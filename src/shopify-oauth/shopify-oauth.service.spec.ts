import { Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { ShopifyOAuthService } from './shopify-oauth.service';
import { issueState } from './oauth-crypto';

const SECRET = 'shpss_secret';
const SHOP = 'acme.myshopify.com';
const NOW = 1_700_000_000_000;

describe('ShopifyOAuthService', () => {
  let service: ShopifyOAuthService;
  let prisma: { tenant: { upsert: jest.Mock; findUnique: jest.Mock } };
  let registrar: { registerAll: jest.Mock };
  let tokens: { exchangeCode: jest.Mock; persist: jest.Mock };

  const config = {
    getOrThrow: jest.fn((k: string) => ({
      SHOPIFY_API_KEY: 'client_id_123',
      SHOPIFY_API_SECRET: SECRET,
      SHOPIFY_APP_URL: 'https://search.example.com/',
    })[k]),
    get: jest.fn((k: string) => ({
      SHOPIFY_API_KEY: 'client_id_123',
      SHOPIFY_API_SECRET: SECRET,
      SHOPIFY_APP_URL: 'https://search.example.com/',
    })[k]),
  };

  function signedCallback(overrides: Record<string, string> = {}): Record<string, string> {
    const params: Record<string, string> = {
      code: 'authcode', shop: SHOP, state: issueState(SHOP, SECRET, NOW),
      timestamp: '1700000000', ...overrides,
    };
    const message = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
    return { ...params, hmac: createHmac('sha256', SECRET).update(message).digest('hex') };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    config.get.mockImplementation((k: string) => ({
      SHOPIFY_API_KEY: 'client_id_123',
      SHOPIFY_API_SECRET: SECRET,
      SHOPIFY_APP_URL: 'https://search.example.com/',
    })[k]);
    prisma = {
      tenant: {
        upsert: jest.fn().mockResolvedValue({ id: 't1', shopDomain: SHOP }),
        // Read before the upsert to tell a first install from a reinstall.
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    registrar = { registerAll: jest.fn().mockResolvedValue(undefined) };
    tokens = {
      exchangeCode: jest.fn().mockResolvedValue({ access_token: 'shpat_live', scope: 'read_products', expires_in: 3600, refresh_token: 'shprt_x', refresh_token_expires_in: 7776000 }),
      persist: jest.fn().mockResolvedValue(undefined),
    };
    service = new ShopifyOAuthService(config as any, prisma as any, registrar as any, tokens as any);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true, json: async () => ({ access_token: 'shpat_live', scope: 'read_products' }),
    }) as never;
  });

  describe('configuration', () => {
    // A present-but-blank variable is the usual shape of a half-finished
    // deploy, and it previously produced an authorize URL with no client_id.
    it.each(['SHOPIFY_API_KEY', 'SHOPIFY_API_SECRET', 'SHOPIFY_APP_URL'])(
      'refuses to build an install URL when %s is blank', (blank) => {
        config.get.mockImplementation((k: string) => (k === blank ? '   ' : 'value'));
        const svc = new ShopifyOAuthService(config as any, prisma as any, { registerAll: jest.fn() } as any, tokens as any);

        expect(() => svc.buildInstallUrl('acme', NOW)).toThrow(new RegExp(blank));
      });
  });

  describe('buildInstallUrl', () => {
    it('targets the shop with client_id, scope, redirect_uri and state', () => {
      const url = new URL(service.buildInstallUrl('acme', NOW));

      expect(url.origin + url.pathname).toBe(`https://${SHOP}/admin/oauth/authorize`);
      expect(url.searchParams.get('client_id')).toBe('client_id_123');
      expect(url.searchParams.get('scope')).toBe('read_products');
      expect(url.searchParams.get('redirect_uri')).toBe('https://search.example.com/shopify/oauth/callback');
      expect(url.searchParams.get('state')).toBeTruthy();
    });

    // Otherwise the merchant could be redirected to a host of someone's choosing.
    it('refuses a shop that is not on myshopify.com', () => {
      expect(() => service.buildInstallUrl('evil.com', NOW)).toThrow(/myshopify\.com/);
    });
  });

  describe('buildPostInstallUrl', () => {
    // Review flags an install that ends on the admin apps list as "did not
    // redirect to the app", and the merchant has nothing to click there either.
    it('deep links into the theme editor with the search bar queued', () => {
      const url = new URL(service.buildPostInstallUrl('acme'));

      expect(url.origin + url.pathname).toBe(`https://${SHOP}/admin/themes/current/editor`);
      expect(url.searchParams.get('addAppBlockId')).toBe('client_id_123/search-bar');
      expect(url.searchParams.get('target')).toBe('newAppsSection');
    });

    // A bar that only exists on the home page is a bar most shoppers never
    // meet: the theme's own search field lands them on /search.
    it('defaults to the search template', () => {
      const url = new URL(service.buildPostInstallUrl('acme'));
      expect(url.searchParams.get('template')).toBe('search');
    });

    it('can still target the home page', () => {
      const url = new URL(service.buildPostInstallUrl('acme', 'index'));
      expect(url.searchParams.get('template')).toBe('index');
    });

    it('refuses a shop that is not on myshopify.com', () => {
      expect(() => service.buildPostInstallUrl('evil.com')).toThrow(/myshopify\.com/);
    });
  });

  describe('handleCallback', () => {
    it('exchanges the code and records the install', async () => {
      const tenant = await service.handleCallback(signedCallback(), NOW);

      expect(tokens.exchangeCode).toHaveBeenCalledWith(SHOP, 'authcode');
      expect(prisma.tenant.upsert).toHaveBeenCalledWith(expect.objectContaining({
        where: { shopDomain: SHOP },
      }));
      expect(tenant).toEqual({ id: 't1', shopDomain: SHOP });
    });

    // The access token lasts an hour; without the refresh token stored the
    // merchant would have to reinstall after it lapses.
    it('persists the refresh token and expiries', async () => {
      await service.handleCallback(signedCallback(), NOW);
      expect(tokens.persist).toHaveBeenCalledWith(SHOP,
        expect.objectContaining({ refresh_token: 'shprt_x', expires_in: 3600 }), expect.any(Date));
    });

    // The HMAC is the only thing proving the callback came from Shopify.
    it('rejects a callback with an invalid HMAC before exchanging anything', async () => {
      const forged = { ...signedCallback(), hmac: 'deadbeef' };

      await expect(service.handleCallback(forged, NOW)).rejects.toThrow(UnauthorizedException);
      expect(tokens.exchangeCode).not.toHaveBeenCalled();
    });

    it('rejects a stale state', async () => {
      const cb = signedCallback();
      await expect(service.handleCallback(cb, NOW + 20 * 60 * 1000)).rejects.toThrow(/state/i);
      expect(tokens.exchangeCode).not.toHaveBeenCalled();
    });

    it('rejects a state issued for another shop', async () => {
      const cb = signedCallback({ state: issueState('other.myshopify.com', SECRET, NOW) });
      await expect(service.handleCallback(cb, NOW)).rejects.toThrow(/state/i);
    });

    it('rejects a missing code', async () => {
      const { code, ...rest } = signedCallback();
      await expect(service.handleCallback(rest, NOW)).rejects.toThrow(/Missing shop or code/);
    });

    it('surfaces a failed token exchange', async () => {
      tokens.exchangeCode.mockRejectedValue(new Error('Shopify token endpoint 401'));
      await expect(service.handleCallback(signedCallback(), NOW)).rejects.toThrow(/401/);
    });

    // A reinstall must not orphan the merchant's settings or widget key.
    it('upserts on the shop domain so a reinstall reuses the tenant', async () => {
      await service.handleCallback(signedCallback(), NOW);
      const call = prisma.tenant.upsert.mock.calls[0][0];

      expect(call.where).toEqual({ shopDomain: SHOP });
      expect(call.update).toMatchObject({ shopAccessToken: 'shpat_live', shopScopes: 'read_products' });
      expect(call.create).toMatchObject({ shopDomain: SHOP, platform: 'shopify' });
      expect(call.create.apiKey).toMatch(/^sk_[0-9a-f]{48}$/);
    });
  });

  // A webhook that fails to register must not fail the merchant's install.
  // A reinstall re-grants the token and re-registers webhooks; an install
  // failure that only affects reinstalls is otherwise invisible in the data.
  it('marks a first install and a reinstall differently', async () => {
    const line = () => (logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('EVENT ')) ?? '');
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    await service.handleCallback(signedCallback(), NOW);
    expect(JSON.parse(line().slice(6))).toMatchObject({ event: 'install', shop: SHOP, reinstall: false });

    logSpy.mockClear();
    prisma.tenant.findUnique.mockResolvedValue({ installedAt: new Date() });
    await service.handleCallback(signedCallback(), NOW);
    expect(JSON.parse(line().slice(6))).toMatchObject({ event: 'install', reinstall: true });

    logSpy.mockRestore();
  });

  it('registers webhooks after a successful install', async () => {
    await service.handleCallback(signedCallback(), NOW);
    expect(registrar.registerAll).toHaveBeenCalledWith(SHOP, 'shpat_live');
  });

  it('still completes the install when webhook registration rejects', async () => {
    registrar.registerAll.mockRejectedValue(new Error('shopify down'));
    await expect(service.handleCallback(signedCallback(), NOW)).resolves.toMatchObject({ shopDomain: SHOP });
  });
});
