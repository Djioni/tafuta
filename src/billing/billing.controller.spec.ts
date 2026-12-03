import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { SESSION_COOKIE } from '../shopify-oauth/session-cookie';
import { BillingController } from './billing.controller';

describe('BillingController.plans', () => {
  it('exposes answer allowances without an unenforced product cap', () => {
    const controller = new BillingController({} as any, {} as any, {} as any, {} as any);
    const result = controller.plans();
    expect(result.plans).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'starter', aiSearches: 1000 }),
    ]));
    expect(result.plans.every((plan) => !Object.prototype.hasOwnProperty.call(plan, 'maxProducts'))).toBe(true);
  });
});

describe('BillingController.billingReturn', () => {
  let controller: BillingController;
  let billing: any;
  let prisma: any;
  let oauth: any;
  let res: { redirect: jest.Mock; cookie: jest.Mock };

  beforeEach(() => {
    billing = { syncPlanFromShopify: jest.fn().mockResolvedValue('growth') };
    prisma = { tenant: { findUnique: jest.fn().mockResolvedValue({ plan: 'trial' }) } };
    oauth = {
      buildHomeUrl: jest.fn((shop: string) => `https://app.example.com/?shop=${shop}`),
      issueSessionFor: jest.fn(() => 'fresh-session'),
    };
    controller = new BillingController(billing, {} as any, prisma, oauth);
    res = { redirect: jest.fn(), cookie: jest.fn() };
  });

  // The merchant needs to see whether the upgrade actually landed, which the
  // admin apps list cannot tell them.
  it('sends the merchant back to the app page, having synced the plan', async () => {
    await controller.billingReturn('acme.myshopify.com', res as never);
    expect(billing.syncPlanFromShopify).toHaveBeenCalledWith('acme.myshopify.com');
    expect(res.redirect).toHaveBeenCalledWith(
      'https://app.example.com/?shop=acme.myshopify.com');
  });

  // `shop` lands in a Location header, so an unvalidated value turns a link on
  // our own domain into a redirect to anywhere — a phishing primitive.
  it.each([
    'evil.com',
    'https://evil.com',
    'acme.myshopify.com.evil.com',
    'evil.com/acme.myshopify.com',
    '//evil.com',
    '169.254.169.254',
  ])('refuses to redirect to %s', async (shop) => {
    await expect(controller.billingReturn(shop, res as never)).rejects.toThrow();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('refuses a shop with no installation', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null);
    await expect(controller.billingReturn('acme.myshopify.com', res as never))
      .rejects.toThrow(BadRequestException);
    expect(res.redirect).not.toHaveBeenCalled();
  });

  // A sync failure is forgiven; an unverified shop is not.
  it('still redirects when the plan sync fails', async () => {
    billing.syncPlanFromShopify.mockRejectedValue(new Error('shopify down'));
    await controller.billingReturn('acme.myshopify.com', res as never);
    expect(res.redirect).toHaveBeenCalledWith(
      'https://app.example.com/?shop=acme.myshopify.com');
  });
});

describe('BillingController.merchantSubscribe', () => {
  let controller: BillingController;
  let billing: any;
  let oauth: any;
  let res: { redirect: jest.Mock };
  const SHOP = 'acme.myshopify.com';
  const req = (cookie?: string): any => ({ headers: cookie ? { cookie } : {} });

  beforeEach(() => {
    billing = { startSubscription: jest.fn().mockResolvedValue({ confirmationUrl: 'https://shopify/confirm' }) };
    oauth = {
      shopFromSession: jest.fn(() => SHOP),
      checkCsrf: jest.fn(() => true),
      buildHomeUrl: jest.fn(),
      issueSessionFor: jest.fn(),
    };
    // merchantSubscribe reads the tenant so the subscribe_started event can
    // carry the plan the merchant is coming from.
    const prisma = { tenant: { findUnique: jest.fn().mockResolvedValue({ id: 't1', plan: 'trial' }) } };
    controller = new BillingController(billing, {} as any, prisma as any, oauth);
    res = { redirect: jest.fn() };
  });

  it('starts the subscription and sends the merchant to Shopify to approve', async () => {
    await controller.merchantSubscribe(req(`${SESSION_COOKIE}=good`), { plan: 'growth', csrf: 'c' }, res as never);
    expect(billing.startSubscription).toHaveBeenCalledWith(SHOP, 'growth');
    expect(res.redirect).toHaveBeenCalledWith('https://shopify/confirm');
  });

  // The shop must come from the signed cookie. Taking it from the body would
  // let anyone start a subscription against a store that is not theirs.
  it('ignores any shop named in the body', async () => {
    await controller.merchantSubscribe(
      req(`${SESSION_COOKIE}=good`), { plan: 'growth', csrf: 'c', shop: 'victim.myshopify.com' } as never, res as never);
    expect(billing.startSubscription).toHaveBeenCalledWith(SHOP, 'growth');
  });

  it('refuses when no session cookie is present', async () => {
    await expect(controller.merchantSubscribe(req(), { plan: 'growth', csrf: 'c' }, res as never))
      .rejects.toThrow(UnauthorizedException);
    expect(billing.startSubscription).not.toHaveBeenCalled();
  });

  it('refuses an expired or forged session', async () => {
    oauth.shopFromSession.mockReturnValue(null);
    await expect(controller.merchantSubscribe(req(`${SESSION_COOKIE}=bad`), { plan: 'growth', csrf: 'c' }, res as never))
      .rejects.toThrow(UnauthorizedException);
    expect(billing.startSubscription).not.toHaveBeenCalled();
  });

  // A cookie is sent automatically, so a cross-site form would otherwise be
  // able to start a charge on the merchant's behalf.
  it('refuses a submission without a matching CSRF token', async () => {
    oauth.checkCsrf.mockReturnValue(false);
    await expect(controller.merchantSubscribe(req(`${SESSION_COOKIE}=good`), { plan: 'growth', csrf: 'wrong' }, res as never))
      .rejects.toThrow(ForbiddenException);
    expect(billing.startSubscription).not.toHaveBeenCalled();
  });
});
