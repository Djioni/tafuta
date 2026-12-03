import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { UsageService } from '../billing/usage.service';
import { PLANS, Plan } from '../billing/plans';
import { ShopifyOAuthService } from './shopify-oauth.service';
import { normaliseAdminDomain } from '../shopify/shop-domain';
import { readSessionCookie, setSessionCookie } from './session-cookie';

/**
 * The bare app URL, which is what Shopify itself opens.
 *
 * It serves three callers off one route:
 *
 *   no shop → a health probe or stray visit, answered with JSON;
 *   shop not installed → start OAuth, because Shopify opens this URL to begin
 *     a managed install and a 404 here fails the "authenticates immediately
 *     after install" review check;
 *   shop installed and proven → the app's homepage, because the OAuth callback
 *     sends the merchant back here and review expects an install to end on the
 *     app's own UI.
 *
 * "Proven" means either Shopify signed the request (it appends an HMAC when a
 * merchant opens the app from their admin) or the caller sends the session
 * cookie set at the end of an install. A bare ?shop= is nobody's proof and is
 * shown a page with no billing controls and no usage figures on it.
 */
@Controller()
export class AppEntryController {
  constructor(
    private oauth: ShopifyOAuthService,
    private prisma: PrismaService,
    private usage: UsageService,
  ) {}

  @Get()
  async entry(
    @Req() req: Request,
    @Query() query: Record<string, string | undefined>,
    @Res() res: Response,
  ) {
    const shop = query.shop;
    if (!shop) return res.json({ service: 'smart-search-ai', status: 'ok' });

    let shopDomain: string;
    try {
      shopDomain = normaliseAdminDomain(shop);
    } catch {
      // Rejects anything that is not *.myshopify.com. A bad shop is a caller
      // error, not a server fault, so it should not surface as a 500.
      return res.status(400).json({ error: `Not a Shopify shop domain: ${shop}` });
    }

    const tenant = await this.prisma.tenant.findUnique({ where: { shopDomain } });
    if (!tenant) return res.redirect(this.oauth.buildInstallUrl(shopDomain));

    // Shopify signing the request is proof in itself, and it is how a merchant
    // arrives from their admin, so that opens a fresh session. Otherwise the
    // only credential is the cookie set at the end of an install.
    let session: string | null = null;
    if (this.oauth.requestIsFromShopify(query)) {
      session = this.oauth.issueSessionFor(shopDomain);
      setSessionCookie(res, session);
    } else {
      const cookie = readSessionCookie(req);
      if (cookie && this.oauth.shopFromSession(cookie) === shopDomain) session = cookie;
    }

    // An unproven caller gets a page, not a redirect back into OAuth: bouncing
    // them would risk a loop for any client that does not keep cookies, and
    // this route has to answer 200 for the install review check.
    if (!session) {
      return res.type('html').send(
        signedOutPage(shopDomain, `/shopify/oauth/install?shop=${encodeURIComponent(shopDomain)}`));
    }

    const state = await this.usage.stateFor(tenant.id, tenant.plan);
    return res.type('html').send(
      homePage({
        shopDomain,
        searchEditorUrl: this.oauth.buildPostInstallUrl(shopDomain, 'search'),
        homeEditorUrl: this.oauth.buildPostInstallUrl(shopDomain, 'index'),
        csrf: this.oauth.csrfToken(session),
        currentPlanId: state.plan.id,
        used: state.used,
        limit: state.limit,
      }),
    );
  }
}

/** Escapes anything interpolated into the markup. */
function esc(value: string | number): string {
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function allowance(plan: Plan): string {
  return plan.aiSearches === null
    ? 'Unlimited AI searches'
    : `${plan.aiSearches.toLocaleString('en-US')} AI searches${plan.monthly ? ' a month' : ''}`;
}

function priceLabel(plan: Plan): string {
  if (plan.priceUsd === null) return 'Talk to us';
  if (plan.priceUsd === 0) return 'Free';
  return `$${plan.priceUsd}<span class="per">/month</span>`;
}

interface HomePageModel {
  shopDomain: string;
  searchEditorUrl: string;
  homeEditorUrl: string;
  csrf: string;
  currentPlanId: string;
  used: number;
  limit: number | null;
}

function planCard(plan: Plan, model: HomePageModel): string {
  const current = plan.id === model.currentPlanId;
  // Enterprise has no price to charge and the trial is what every shop starts
  // on, so neither is something a merchant can select here.
  const selectable = !current && plan.priceUsd !== null && plan.priceUsd > 0;

  const action = current
    ? '<span class="badge">Current plan</span>'
    : selectable
      ? `<form method="post" action="/billing/merchant/subscribe">
           <input type="hidden" name="csrf" value="${esc(model.csrf)}">
           <input type="hidden" name="plan" value="${esc(plan.id)}">
           <button type="submit">Choose ${esc(plan.label)}</button>
         </form>`
      : plan.priceUsd === null
        ? '<a class="link" href="mailto:hello@agentic-team-ai.com?subject=Smart%20Search%20AI%20Enterprise">Contact us</a>'
        : '';

  return `<li class="${current ? 'plan current' : 'plan'}">
    <h3>${esc(plan.label)}</h3>
    <p class="price">${priceLabel(plan)}</p>
    <p class="allow">${esc(allowance(plan))}</p>
    ${action}
  </li>`;
}

function homePage(model: HomePageModel): string {
  const usageLine =
    model.limit === null
      ? `${esc(model.used)} AI searches used`
      : `${esc(model.used)} of ${esc(model.limit)} AI searches used`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Search AI</title>
<style>
  :root { color-scheme: light dark; --bg:#f6f6f7; --card:#fff; --line:#e3e3e3; --ink:#1a1a1a; --mute:#5c5f62; --accent:#1a1a1a; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#1a1a1a; --card:#242424; --line:#3a3a3a; --ink:#f6f6f7; --mute:#b5b5b5; --accent:#f6f6f7; }
  }
  * { box-sizing:border-box; }
  body { margin:0; padding:2rem 1rem; background:var(--bg); color:var(--ink);
         font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  .wrap { max-width:52rem; margin:0 auto; }
  section { background:var(--card); border:1px solid var(--line); border-radius:12px;
            padding:1.75rem; margin-bottom:1.25rem; }
  h1 { font-size:1.5rem; margin:0 0 .25rem; }
  h2 { font-size:1.1rem; margin:0 0 .75rem; }
  h3 { font-size:1rem; margin:0 0 .5rem; }
  p { margin:0 0 .75rem; color:var(--mute); }
  .shop { font-size:.875rem; margin-bottom:1.5rem; }
  ol { color:var(--mute); padding-left:1.2rem; margin:0 0 1.25rem; }
  li { margin-bottom:.3rem; }
  a.cta, button { display:inline-block; background:var(--accent);
        color:var(--card); border:0; text-decoration:none; cursor:pointer;
        padding:.7rem 1.15rem; border-radius:8px; font-weight:600; font-size:.95rem;
        font-family:inherit; }
  a.cta:hover, button:hover { opacity:.85; }
  ul.plans { list-style:none; display:grid; gap:1rem; padding:0; margin:0;
             grid-template-columns:repeat(auto-fit,minmax(11rem,1fr)); }
  li.plan { border:1px solid var(--line); border-radius:10px; padding:1.1rem; margin:0; }
  li.plan.current { border-color:var(--accent); border-width:2px; }
  .price { font-size:1.35rem; color:var(--ink); font-weight:600; margin-bottom:.25rem; }
  .price .per { font-size:.8rem; font-weight:400; color:var(--mute); }
  .allow { font-size:.875rem; min-height:2.6em; }
  .badge { display:inline-block; font-size:.8rem; font-weight:600; padding:.35rem .7rem;
           border:1px solid var(--accent); border-radius:6px; }
  .link { color:var(--ink); font-size:.875rem; }
  .hint { margin:.85rem 0 0; font-size:.875rem; color:var(--mute); }
  .usage { font-size:.9rem; }
</style>
</head>
<body>
<div class="wrap">
  <section>
    <h1>Smart Search AI is installed</h1>
    <p class="shop">${esc(model.shopDomain)}</p>
    <h2>One step left — put the search bar on your storefront</h2>
    <ol>
      <li>Open the theme editor with the button below.</li>
      <li>The AI search bar is added for you; drag it where you want it.</li>
      <li>Press <strong>Save</strong> in the theme editor.</li>
    </ol>
    <a class="cta" href="${esc(model.searchEditorUrl)}">Add it to my search page</a>
    <p class="hint">Your search page is where shoppers land when they use your
      theme's search — start there. You can also
      <a class="link" href="${esc(model.homeEditorUrl)}">add it to your home page</a>,
      and the same block can go on any other template from the theme editor.</p>
  </section>

  <section>
    <h2>Your plan</h2>
    <p class="usage">${usageLine}. Typing is always free — only a submitted question uses one.</p>
    <ul class="plans">
      ${Object.values(PLANS).map((p) => planCard(p, model)).join('\n')}
    </ul>
  </section>
</div>
</body>
</html>`;
}

/**
 * Shown when we cannot tell who the caller is. Deliberately carries no usage
 * figures and no billing controls: naming a shop in a query string is not
 * proof of owning it.
 */
function signedOutPage(shopDomain: string, installUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Search AI</title>
<style>
  :root { color-scheme: light dark; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#f6f6f7; color:#1a1a1a;
         font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; }
  main { max-width:30rem; margin:1rem; padding:2.5rem; background:#fff; border:1px solid #e3e3e3; border-radius:12px; }
  h1 { font-size:1.35rem; margin:0 0 .5rem; }
  p { color:#5c5f62; margin:0 0 .5rem; }
  .shop { font-size:.875rem; color:#8a8a8a; }
  a.cta { display:inline-block; background:#1a1a1a; color:#fff; text-decoration:none;
          padding:.7rem 1.15rem; border-radius:8px; font-weight:600; font-size:.95rem; }
  @media (prefers-color-scheme: dark) {
    body { background:#1a1a1a; color:#f6f6f7; }
    main { background:#242424; border-color:#3a3a3a; }
    p { color:#b5b5b5; }
    a.cta { background:#f6f6f7; color:#1a1a1a; }
  }
</style>
</head>
<body>
<main>
  <h1>Smart Search AI</h1>
  <p>Open this app from your Shopify admin to manage your search bar and your plan.</p>
  <p><a class="cta" href="${esc(installUrl)}">Open the app</a></p>
  <p class="shop">${esc(shopDomain)}</p>
</main>
</body>
</html>`;
}
