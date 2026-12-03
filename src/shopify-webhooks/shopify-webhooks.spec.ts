import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { verifyWebhookHmac } from '../shopify-oauth/oauth-crypto';
import { ShopifyWebhookGuard } from './shopify-webhook.guard';
import { ShopifyWebhooksController, shopOf, shopOfSubscription } from './shopify-webhooks.controller';
import { ShopifyWebhooksService } from './shopify-webhooks.service';

const SECRET = 'shpss_secret';
const BODY = Buffer.from(JSON.stringify({ shop_domain: 'acme.myshopify.com', shop_id: 1 }));
const sign = (body: Buffer, secret = SECRET) =>
  createHmac('sha256', secret).update(body).digest('base64');

describe('verifyWebhookHmac', () => {
  // Webhooks sign the raw body as base64; the OAuth callback signs the sorted
  // query string as hex. Swapping the two rejects everything.
  it('accepts a correctly signed raw body', () => {
    expect(verifyWebhookHmac(BODY, sign(BODY), SECRET)).toBe(true);
  });

  it('rejects a body that was altered after signing', () => {
    const tampered = Buffer.from(JSON.stringify({ shop_domain: 'victim.myshopify.com' }));
    expect(verifyWebhookHmac(tampered, sign(BODY), SECRET)).toBe(false);
  });

  it('rejects the wrong secret, a missing header and a missing body', () => {
    expect(verifyWebhookHmac(BODY, sign(BODY, 'other'), SECRET)).toBe(false);
    expect(verifyWebhookHmac(BODY, undefined, SECRET)).toBe(false);
    expect(verifyWebhookHmac(undefined, sign(BODY), SECRET)).toBe(false);
  });

  // A hex digest is the OAuth format; accepting it here would mean accepting
  // a signature computed the wrong way.
  it('rejects a hex digest of the same body', () => {
    const hex = createHmac('sha256', SECRET).update(BODY).digest('hex');
    expect(verifyWebhookHmac(BODY, hex, SECRET)).toBe(false);
  });
});

describe('shopOf', () => {
  // The HMAC covers the body only, so the shop must come from the body.
  // Trusting X-Shopify-Shop-Domain would let a replayed webhook be redirected
  // at another merchant and delete their entire dataset.
  it('reads shop_domain from a compliance payload', () => {
    expect(shopOf({ shop_domain: 'Acme.myshopify.com', shop_id: 1 })).toBe('acme.myshopify.com');
  });

  it('reads myshopify_domain from the app/uninstalled Shop payload', () => {
    expect(shopOf({ id: 1, domain: 'acme.com', myshopify_domain: 'acme.myshopify.com' }))
      .toBe('acme.myshopify.com');
  });

  it('refuses a payload with no shop domain', () => {
    expect(() => shopOf({})).toThrow(/no shop domain/);
    expect(() => shopOf({ shop_domain: '  ' })).toThrow(/no shop domain/);
    expect(() => shopOf({ shop_domain: 123 } as never)).toThrow(/no shop domain/);
  });
});

describe('ShopifyWebhookGuard', () => {
  const NOW = new Date('2026-08-19T12:00:00Z');
  const ctx = (req: unknown) => ({ switchToHttp: () => ({ getRequest: () => req }) }) as any;
  const guardWith = (secret?: string) => new ShopifyWebhookGuard({ get: () => secret } as any);
  const req = (extra: Record<string, string> = {}) => ({
    rawBody: BODY,
    headers: { 'x-shopify-hmac-sha256': sign(BODY), 'x-shopify-triggered-at': NOW.toISOString(), ...extra },
  });

  beforeEach(() => jest.useFakeTimers().setSystemTime(NOW));
  afterEach(() => jest.useRealTimers());

  it('admits a correctly signed, fresh webhook', () => {
    expect(guardWith(SECRET).canActivate(ctx(req()))).toBe(true);
  });

  // These endpoints delete a merchant's entire dataset.
  it('rejects an unsigned webhook', () => {
    expect(() => guardWith(SECRET).canActivate(ctx({ rawBody: BODY, headers: {} })))
      .toThrow(UnauthorizedException);
  });

  it('fails closed when the app secret is not configured', () => {
    expect(() => guardWith(undefined).canActivate(ctx(req()))).toThrow(UnauthorizedException);
    expect(() => guardWith('   ').canActivate(ctx(req()))).toThrow(UnauthorizedException);
  });

  // A signature never expires on its own, so a captured delivery could be
  // replayed forever.
  it('rejects a replayed webhook older than the window', () => {
    const old = new Date(NOW.getTime() - 25 * 60 * 60 * 1000).toISOString();
    expect(() => guardWith(SECRET).canActivate(ctx(req({ 'x-shopify-triggered-at': old }))))
      .toThrow(/stale/i);
  });

  // x-shopify-triggered-at is stamped once and not restamped on retry, and
  // Shopify retries a failed delivery across four hours. A window tighter than
  // that answered its own retries with 401.
  it('admits a retry of a delivery Shopify first sent hours ago', () => {
    const firstTried = new Date(NOW.getTime() - 4 * 60 * 60 * 1000).toISOString();
    expect(guardWith(SECRET).canActivate(ctx(req({ 'x-shopify-triggered-at': firstTried }))))
      .toBe(true);
  });

  it('rejects a webhook with a missing or unparseable trigger time', () => {
    const { 'x-shopify-triggered-at': _drop, ...headers } = req().headers as Record<string, string>;
    expect(() => guardWith(SECRET).canActivate(ctx({ rawBody: BODY, headers }))).toThrow(/stale/i);
    expect(() => guardWith(SECRET).canActivate(ctx(req({ 'x-shopify-triggered-at': 'not-a-date' }))))
      .toThrow(/stale/i);
  });

  it('tolerates a minute of clock skew in either direction', () => {
    const slightlyFuture = new Date(NOW.getTime() + 30 * 1000).toISOString();
    expect(guardWith(SECRET).canActivate(ctx(req({ 'x-shopify-triggered-at': slightlyFuture })))).toBe(true);
  });
});

describe('ShopifyWebhooksService', () => {
  const TENANT = { id: 't1', shopDomain: 'acme.myshopify.com' };
  let prisma: any;
  let pinecone: any;
  let service: ShopifyWebhooksService;
  let lifecycle: any;

  beforeEach(() => {
    prisma = {
      tenant: { findUnique: jest.fn().mockResolvedValue(TENANT), delete: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      product: { deleteMany: jest.fn() },
      catalogJob: { deleteMany: jest.fn() },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    pinecone = { deleteNamespace: jest.fn().mockResolvedValue(undefined) };
    lifecycle = { paidActive: jest.fn().mockResolvedValue(undefined) };
    service = new ShopifyWebhooksService(prisma, pinecone, lifecycle);
  });

  it('erases vectors, products, jobs and the tenant on shop/redact', async () => {
    await service.redactShop('acme.myshopify.com');

    expect(pinecone.deleteNamespace).toHaveBeenCalledWith('t1');
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.product.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 't1' } });
    expect(prisma.tenant.delete).toHaveBeenCalledWith({ where: { id: 't1' } });
  });

  // Deleting rows first would strand vectors with nothing left to find them by.
  it('does not delete rows if the vector delete fails', async () => {
    pinecone.deleteNamespace.mockRejectedValue(new Error('pinecone down'));

    await expect(service.redactShop('acme.myshopify.com')).rejects.toThrow('pinecone down');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('is a no-op for a shop that was never stored', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null);
    await service.redactShop('unknown.myshopify.com');
    expect(pinecone.deleteNamespace).not.toHaveBeenCalled();
  });

  // A captured redact stays replayable for as long as the guard admits it.
  it('ignores a redact that predates the current install', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      ...TENANT,
      installedAt: new Date('2026-08-20T12:00:00Z'),
    });

    await service.redactShop('acme.myshopify.com', '2026-08-19T12:00:00Z');

    expect(pinecone.deleteNamespace).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('redacts when the trigger came after the install', async () => {
    prisma.tenant.findUnique.mockResolvedValue({
      ...TENANT,
      installedAt: new Date('2026-08-19T12:00:00Z'),
    });

    await service.redactShop('acme.myshopify.com', '2026-08-20T12:00:00Z');

    expect(prisma.$transaction).toHaveBeenCalled();
  });

  // The tenant survives uninstall so a reinstall keeps settings and widget key.
  it('clears only the token on uninstall', async () => {
    await service.handleUninstall('acme.myshopify.com');

    expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
      where: { shopDomain: 'acme.myshopify.com' },
      data: { shopAccessToken: null, installedAt: null },
    });
    expect(prisma.tenant.delete).not.toHaveBeenCalled();
  });

  // Shopify is the authority on what a merchant pays for.
  describe('subscription updates', () => {
    it('promotes the tenant when a subscription becomes ACTIVE', async () => {
      await service.applySubscriptionUpdate(
        'acme.myshopify.com', 'Smart Search AI — Growth', 'ACTIVE', 'growth', {
          id: 'gid://shopify/AppSubscription/1', test: false,
          currentPeriodEnd: '2026-10-01T00:00:00Z',
        },
      );
      expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
        where: { shopDomain: 'acme.myshopify.com' }, data: {
          plan: 'growth',
          shopSubscriptionId: 'gid://shopify/AppSubscription/1',
          shopSubscriptionStatus: 'ACTIVE',
          shopSubscriptionPlan: 'growth',
          shopSubscriptionTest: false,
          shopSubscriptionCurrentPeriodEnd: new Date('2026-10-01T00:00:00Z'),
        },
      });
      expect(lifecycle.paidActive).toHaveBeenCalledWith('t1', 'acme.myshopify.com', 'growth');
    });

    it.each(['CANCELLED', 'DECLINED', 'EXPIRED', 'FROZEN', 'PENDING'])(
      'drops back to the trial when the subscription is %s', async (status) => {
        await service.applySubscriptionUpdate('acme.myshopify.com', 'Smart Search AI — Pro', status, 'pro');
        expect(prisma.tenant.updateMany).toHaveBeenCalledWith({
          where: { shopDomain: 'acme.myshopify.com' }, data: expect.objectContaining({
            plan: 'trial', shopSubscriptionStatus: status, shopSubscriptionPlan: 'pro',
          }),
        });
      });
  });

  // Shopify names the topic in a header, not the path, so one URI serves all
  // three compliance topics.
  describe('compliance dispatcher', () => {
    let controller: ShopifyWebhooksController;
    let svc: any;

    beforeEach(() => {
      svc = { redactShop: jest.fn().mockResolvedValue(undefined), recordCustomerRequest: jest.fn().mockResolvedValue(undefined) };
      controller = new ShopifyWebhooksController(svc, { planIdFromName: jest.fn() } as any);
    });

    const TRIGGERED = '2026-08-20T12:00:00Z';

    it('routes shop/redact to the eraser with the trigger time', () => {
      controller.compliance('shop/redact', TRIGGERED, { shop_domain: 'acme.myshopify.com' });
      expect(svc.redactShop).toHaveBeenCalledWith('acme.myshopify.com', TRIGGERED);
    });

    it.each(['customers/redact', 'customers/data_request'])('records %s', (topic) => {
      controller.compliance(topic, TRIGGERED, { shop_domain: 'acme.myshopify.com' });
      expect(svc.recordCustomerRequest).toHaveBeenCalledWith(topic, 'acme.myshopify.com', expect.anything());
      expect(svc.redactShop).not.toHaveBeenCalled();
    });

    // A verified request naming an unknown topic is misconfiguration, and
    // acknowledging it would hide that.
    it('rejects a topic it does not handle', () => {
      expect(() => controller.compliance('orders/create', TRIGGERED, { shop_domain: 'acme.myshopify.com' }))
        .toThrow(/Unhandled compliance topic/);
    });
  });

  // app/subscriptions/update bodies carry no shop — just { app_subscription }
  // — so every delivery used to 400 here and count against the webhook
  // health score.
  describe('subscription webhook shop resolution', () => {
    let controller: ShopifyWebhooksController;
    let svc: any;

    beforeEach(() => {
      svc = { applySubscriptionUpdate: jest.fn().mockResolvedValue('growth') };
      controller = new ShopifyWebhooksController(svc, { planIdFromName: () => 'growth' } as any);
    });

    const SUB = { app_subscription: { name: 'Growth', status: 'ACTIVE' } };

    it('resolves the shop from the header when the body names none', () => {
      expect(shopOfSubscription(SUB, 'acme.myshopify.com')).toBe('acme.myshopify.com');
      controller.appSubscriptionsUpdate('Acme.myshopify.com', SUB);
      expect(svc.applySubscriptionUpdate).toHaveBeenCalledWith(
        'acme.myshopify.com', 'Growth', 'ACTIVE', 'growth', expect.anything(),
      );
    });

    it('prefers the body when it names a shop', () => {
      expect(shopOfSubscription({ ...SUB, shop_domain: 'body.myshopify.com' }, 'acme.myshopify.com'))
        .toBe('body.myshopify.com');
    });

    it('still rejects when neither body nor header names a shop', () => {
      expect(() => shopOfSubscription(SUB, undefined)).toThrow(/no shop domain/);
      expect(() => shopOfSubscription(SUB, 'evil.com')).toThrow(/no shop domain/);
      expect(() => controller.appSubscriptionsUpdate(undefined as never, SUB)).toThrow(/no shop domain/);
    });
  });
});
