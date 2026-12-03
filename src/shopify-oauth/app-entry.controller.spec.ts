import { AppEntryController } from './app-entry.controller';
import { SESSION_COOKIE } from './session-cookie';

const SHOP = 'acme.myshopify.com';
const INSTALL_URL = `https://${SHOP}/admin/oauth/authorize?client_id=k`;

/** A request carrying whatever cookie header the test needs. */
function req(cookie?: string): any {
  return { headers: cookie ? { cookie } : {} };
}

describe('AppEntryController', () => {
  let controller: AppEntryController;
  let oauth: any;
  let prisma: any;
  let usage: any;
  let res: any;

  beforeEach(() => {
    oauth = {
      buildInstallUrl: jest.fn(() => INSTALL_URL),
      buildPostInstallUrl: jest.fn(
        (_shop: string, template = 'search') =>
          `https://${SHOP}/admin/themes/current/editor?template=${template}`,
      ),
      issueSessionFor: jest.fn(() => 'fresh-session'),
      shopFromSession: jest.fn(() => null),
      requestIsFromShopify: jest.fn(() => false),
      csrfToken: jest.fn(() => 'csrf-token'),
    };
    prisma = { tenant: { findUnique: jest.fn().mockResolvedValue({ id: 't1', plan: 'trial' }) } };
    usage = {
      stateFor: jest.fn().mockResolvedValue({
        plan: { id: 'trial', label: 'Trial' }, used: 4, limit: 50,
      }),
    };
    res = {
      json: jest.fn(), redirect: jest.fn(), status: jest.fn(() => res),
      type: jest.fn(() => res), send: jest.fn(), cookie: jest.fn(),
    };
    controller = new AppEntryController(oauth, prisma, usage);
  });

  const html = () => res.send.mock.calls[0][0] as string;

  it('answers a probe with no shop as a health check', async () => {
    await controller.entry(req(), {}, res);
    expect(res.json).toHaveBeenCalledWith({ service: 'smart-search-ai', status: 'ok' });
  });

  it('rejects a shop that is not on myshopify.com', async () => {
    await controller.entry(req(), { shop: 'evil.example.com' }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  // Shopify opens this URL to begin a managed install; a 404 here fails the
  // "authenticates immediately after install" review check.
  it('starts OAuth for a shop that has not installed', async () => {
    prisma.tenant.findUnique.mockResolvedValue(null);
    await controller.entry(req(), { shop: SHOP }, res);
    expect(res.redirect).toHaveBeenCalledWith(INSTALL_URL);
  });

  describe('proving who the caller is', () => {
    it('shows the signed-out page for a bare ?shop=', async () => {
      await controller.entry(req(), { shop: SHOP }, res);
      expect(html()).toContain('Open this app from your Shopify admin');
      expect(html()).not.toContain('AI searches used');
      expect(html()).not.toContain('/billing/merchant/subscribe');
    });

    // Without a way forward the page is a dead end for anyone who opens the
    // app URL directly. Starting OAuth is not a credential, so it is safe here.
    it('offers a way to start OAuth from the signed-out page', async () => {
      await controller.entry(req(), { shop: SHOP }, res);
      expect(html()).toContain(`/shopify/oauth/install?shop=${encodeURIComponent(SHOP)}`);
    });

    it('renders the full page for a session cookie issued for this shop', async () => {
      oauth.shopFromSession.mockReturnValue(SHOP);
      await controller.entry(req(`${SESSION_COOKIE}=good`), { shop: SHOP }, res);
      expect(html()).toContain('Smart Search AI is installed');
      expect(html()).toContain('/billing/merchant/subscribe');
    });

    it('refuses a cookie issued for a different shop', async () => {
      oauth.shopFromSession.mockReturnValue('someone-else.myshopify.com');
      await controller.entry(req(`${SESSION_COOKIE}=wrong-shop`), { shop: SHOP }, res);
      expect(html()).toContain('Open this app from your Shopify admin');
    });

    // This is the leak the security review caught: a session in the query
    // string ends up in browser history and in request logs, so it must not be
    // a credential any more.
    it('does not accept a session passed in the URL', async () => {
      oauth.shopFromSession.mockReturnValue(SHOP);
      await controller.entry(req(), { shop: SHOP, session: 'good' }, res);
      expect(html()).toContain('Open this app from your Shopify admin');
      expect(html()).not.toContain('/billing/merchant/subscribe');
    });

    it('mints and sets a cookie when Shopify signed the request', async () => {
      oauth.requestIsFromShopify.mockReturnValue(true);
      await controller.entry(req(), { shop: SHOP, hmac: 'abc' }, res);
      expect(res.cookie).toHaveBeenCalledWith(
        SESSION_COOKIE, 'fresh-session', expect.objectContaining({
          httpOnly: true, secure: true, sameSite: 'lax',
        }));
      expect(html()).toContain('Smart Search AI is installed');
    });
  });

  describe('the rendered page', () => {
    beforeEach(() => { oauth.shopFromSession.mockReturnValue(SHOP); });
    const render = () => controller.entry(req(`${SESSION_COOKIE}=good`), { shop: SHOP }, res);

    it('offers the theme editor link and the usage figure', async () => {
      await render();
      expect(html()).toContain(`https://${SHOP}/admin/themes/current/editor`);
      expect(html()).toContain('4 of 50 AI searches used');
    });

    // The search page is where the theme's own search field lands shoppers, so
    // that is the placement the page leads with; the home page stays on offer.
    it('leads with the search page and still offers the home page', async () => {
      await render();
      expect(html()).toContain('editor?template=search');
      expect(html()).toContain('editor?template=index');
      expect(html().indexOf('template=search')).toBeLessThan(
        html().indexOf('template=index'),
      );
    });

    // A merchant on trial has to be able to reach a paid plan without
    // contacting support, which App Store review checks for.
    it('offers every paid plan and marks the current one', async () => {
      await render();
      for (const plan of ['starter', 'growth', 'pro']) {
        expect(html()).toContain(`value="${plan}"`);
      }
      expect(html()).toContain('Current plan');
      expect(html()).not.toContain('value="trial"');
      expect(html()).not.toContain('value="enterprise"');
    });

    // The cookie is attached by the browser to any cross-site post, so the
    // form has to prove it came from a page we rendered.
    it('carries a CSRF token and never the session itself', async () => {
      await render();
      expect(html()).toContain('name="csrf" value="csrf-token"');
      expect(html()).not.toContain('name="session"');
      expect(html()).not.toContain('good');
    });

    // The shop reaches the page from a query parameter, so it must not be able
    // to carry markup into it.
    it('escapes the shop domain', async () => {
      const nasty = 'a"><script>x</script>.myshopify.com';
      oauth.shopFromSession.mockReturnValue(nasty);
      await controller.entry(req(`${SESSION_COOKIE}=good`), { shop: nasty }, res);
      if (res.send.mock.calls.length) {
        expect(html()).not.toContain('<script>x</script>');
      }
    });
  });
});
