import { BadRequestException } from '@nestjs/common';
import { BillingService } from './billing.service';

const SHOP = 'acme.myshopify.com';

describe('BillingService', () => {
  let service: BillingService;
  let prisma: any;
  let fetchMock: jest.Mock;
  let tokens: { accessTokenFor: jest.Mock };
  let lifecycle: { paidActive: jest.Mock };

  const config = {
    get: jest.fn((k: string) => ({
      SHOPIFY_APP_URL: 'https://api.example.com/',
      SHOPIFY_BILLING_TEST: 'true',
    })[k]),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = {
      tenant: {
        findUnique: jest.fn().mockResolvedValue({ id: 't1', shopDomain: SHOP, shopAccessToken: 'shpua_x' }),
        update: jest.fn(),
      },
    };
    tokens = { accessTokenFor: jest.fn().mockResolvedValue('shpat_fresh') };
    lifecycle = { paidActive: jest.fn().mockResolvedValue(undefined) };
    service = new BillingService(config as any, prisma, tokens as any, lifecycle as any);
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { appSubscriptionCreate: {
        appSubscription: { id: 'gid://shopify/AppSubscription/1', status: 'PENDING', test: true, currentPeriodEnd: null },
        confirmationUrl: 'https://acme.myshopify.com/admin/charges/1/confirm',
        userErrors: [],
      } } }),
    });
    global.fetch = fetchMock as never;
  });

  const body = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  it('creates a recurring charge at the plan price and returns the confirmation URL', async () => {
    const r = await service.startSubscription(SHOP, 'growth');

    expect(r.confirmationUrl).toMatch(/\/admin\/charges\//);
    const v = body().variables;
    expect(v.name).toBe('Smart Search AI — Growth');
    expect(v.lineItems[0].plan.appRecurringPricingDetails).toEqual({
      price: { amount: 49, currencyCode: 'USD' }, interval: 'EVERY_30_DAYS',
    });
    expect(v.returnUrl).toContain('https://api.example.com/billing/return');
    expect(prisma.tenant.update).toHaveBeenCalledWith({
      where: { shopDomain: SHOP },
      data: {
        shopSubscriptionId: 'gid://shopify/AppSubscription/1',
        shopSubscriptionStatus: 'PENDING',
        shopSubscriptionPlan: 'growth',
        shopSubscriptionTest: true,
        shopSubscriptionCurrentPeriodEnd: null,
      },
    });
  });

  // A live charge on a development store is rejected by Shopify.
  it('marks the charge as a test when explicitly configured for a development store', async () => {
    await service.startSubscription(SHOP, 'starter');
    expect(body().variables.test).toBe(true);
  });

  it('fails closed when billing mode is not explicitly configured', async () => {
    config.get.mockImplementation((key: string) => key === 'SHOPIFY_APP_URL' ? 'https://api.example.com' : undefined);
    await expect(new BillingService(config as any, prisma, tokens as any, lifecycle as any)
      .startSubscription(SHOP, 'starter'))
      .rejects.toThrow(/SHOPIFY_BILLING_TEST/);
    expect(tokens.accessTokenFor).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a live charge only when explicitly told to', async () => {
    config.get.mockImplementation((k: string) => ({
      SHOPIFY_APP_URL: 'https://api.example.com', SHOPIFY_BILLING_TEST: 'false',
    })[k]);
    await new BillingService(config as any, prisma, tokens as any, lifecycle as any).startSubscription(SHOP, 'starter');
    expect(body().variables.test).toBe(false);
  });

  it('refuses plans that cannot be subscribed to', async () => {
    await expect(service.startSubscription(SHOP, 'trial')).rejects.toThrow(/trial needs no subscription/i);
    await expect(service.startSubscription(SHOP, 'enterprise')).rejects.toThrow(/contact sales/i);
    await expect(service.startSubscription(SHOP, 'nonsense')).rejects.toThrow(/Unknown plan/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a shop with no installation', async () => {
    tokens.accessTokenFor.mockRejectedValue(new BadRequestException('no active installation'));
    await expect(service.startSubscription(SHOP, 'pro')).rejects.toThrow(BadRequestException);
  });

  // Offline tokens last an hour, so a stored token may already be dead.
  it('takes the token from the refresher rather than the row', async () => {
    await service.startSubscription(SHOP, 'pro');
    expect(tokens.accessTokenFor).toHaveBeenCalledWith(SHOP);
    expect(fetchMock.mock.calls[0][1].headers['X-Shopify-Access-Token']).toBe('shpat_fresh');
  });

  it('surfaces Shopify userErrors rather than returning a broken URL', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { appSubscriptionCreate: {
      userErrors: [{ field: 'lineItems', message: 'is invalid' }], confirmationUrl: null } } }) });
    await expect(service.startSubscription(SHOP, 'pro')).rejects.toThrow(/is invalid/);
  });

  describe('syncPlanFromShopify', () => {
    // A merchant who declines still lands on the return URL, so the redirect
    // alone cannot be trusted as approval.
    it('reads the plan back from Shopify and stores it', async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { currentAppInstallation: {
        activeSubscriptions: [{
          id: '1', name: 'Smart Search AI — Pro', status: 'ACTIVE', test: false,
          currentPeriodEnd: '2026-10-01T00:00:00Z',
        }] } } }) });

      await expect(service.syncPlanFromShopify(SHOP)).resolves.toBe('pro');
      expect(prisma.tenant.update).toHaveBeenCalledWith({ where: { shopDomain: SHOP }, data: {
        plan: 'pro',
        shopSubscriptionId: '1',
        shopSubscriptionStatus: 'ACTIVE',
        shopSubscriptionPlan: 'pro',
        shopSubscriptionTest: false,
        shopSubscriptionCurrentPeriodEnd: new Date('2026-10-01T00:00:00Z'),
      } });
      expect(lifecycle.paidActive).toHaveBeenCalledWith('t1', SHOP, 'pro');
    });

    it('falls back to the trial when nothing is active', async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { currentAppInstallation: { activeSubscriptions: [] } } }) });
      await expect(service.syncPlanFromShopify(SHOP)).resolves.toBe('trial');
      expect(prisma.tenant.update).toHaveBeenCalledWith({ where: { shopDomain: SHOP }, data: {
        plan: 'trial',
        shopSubscriptionId: null,
        shopSubscriptionStatus: null,
        shopSubscriptionPlan: null,
        shopSubscriptionTest: null,
        shopSubscriptionCurrentPeriodEnd: null,
      } });
    });

    it('ignores a subscription that is not ACTIVE', async () => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: { currentAppInstallation: {
        activeSubscriptions: [{ id: '1', name: 'Smart Search AI — Pro', status: 'PENDING' }] } } }) });
      await expect(service.syncPlanFromShopify(SHOP)).resolves.toBe('trial');
    });
  });

  it('maps a subscription name back to a plan id', () => {
    expect(service.planIdFromName('Smart Search AI — Starter')).toBe('starter');
    expect(service.planIdFromName('Smart Search AI — Growth')).toBe('growth');
    expect(service.planIdFromName('something else')).toBe('trial');
  });
});
