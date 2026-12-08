<p align="center">
  <img src="docs/assets/hero.jpg" alt="Tafuta — AI search bar for e-commerce" width="100%">
</p>

<h3 align="center">Every “no results” is a sale you already paid for.</h3>

<p align="center">
  Tafuta turns your product catalog into a search bar that understands sentences.<br>
  Self-host it for free, install it on Shopify in one click, or let us run it for you.
</p>

<p align="center">
  <a href="https://apps.shopify.com/smart-search-ai"><b>Install on Shopify</b></a> ·
  <a href="#quick-start-docker"><b>Self-host</b></a> ·
  <a href="#services"><b>Hosting &amp; setup services</b></a> ·
  <a href="https://commerce.agentic-team-ai.com"><b>Website</b></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-Elastic%202.0-blue" alt="License: Elastic 2.0">
  <img src="https://img.shields.io/badge/NestJS-11-E0234E" alt="NestJS 11">
  <img src="https://img.shields.io/badge/Shopify-App%20Store-95BF47" alt="Shopify App Store">
  <img src="https://img.shields.io/badge/docker-compose-2496ED" alt="Docker Compose">
</p>

---

## The same shopper, the same words

Most store search engines need every word of the query to appear on a product. A
shopper who describes their *need* instead of your product title gets nothing —
and leaves.

<p align="center">
  <img src="docs/assets/compare.jpg" alt="Classic search returns no results; Tafuta answers with three matching products" width="100%">
</p>

Tafuta reads the constraints inside the sentence — price, category, colour,
size, use — retrieves products **by meaning**, and answers in one line with
clickable results.

<p align="center">
  <img src="docs/assets/demo.gif" alt="Tafuta answering a natural-language search on a Shopify storefront" width="720">
</p>

| A shopper types | Tafuta understands |
| --- | --- |
| “a gift for my sister who runs, under 40” | price ≤ 40 · category: running · intent: gift |
| “do you have the blue one in medium” | colour: blue · size: M · in stock only |
| “something waterproof for hiking in autumn” | attribute: waterproof · use: hiking |

## Three ways to use Tafuta

| | **Self-hosted** | **Shopify app** | **Managed by us** |
| --- | --- | --- | --- |
| Price | Free (Elastic License 2.0) | Free to install, plans from $19/mo | On quote |
| Who runs the server | You | Us | Us |
| Setup | `docker compose up` | One click from the App Store | We do it for you |
| Your catalog | CSV / JSON upload | Read live from Shopify | Any source |
| Model & vector bills | Yours, paid directly | Included in the plan | Included |
| Support | Community (GitHub issues) | Email | Priority |

## Services

Don't want to run servers, or need it done right the first time? We offer:

- **Managed hosting** — Tafuta on our infrastructure for any website (Shopify,
  WooCommerce, custom stack). Updates and monitoring included.
- **Installation & integration** — we deploy Tafuta on your own server, import
  your catalog, and wire the widget into your theme.
- **Testing & tuning** — we test search quality on your real catalog and tune it
  for your vocabulary before you go live.
- **Shopify store setup** — new on Shopify? We help you set up your store and
  launch with AI search from day one.
- **Annual license & maintenance** — a yearly plan for teams that self-host but
  want updates, security fixes and a direct line to the maintainers.

**Contact:** [hello@agentic-team-ai.com](mailto:hello@agentic-team-ai.com?subject=Tafuta%20services) — tell us your platform and catalog size, we reply with a quote.

## How it works

```
 Shopper ──► widget.js ──► Tafuta API ──► NLU (intent, filters)
                                │
                                ├──► Pinecone (semantic retrieval, one namespace per tenant)
                                └──► LLM (one-sentence answer, streamed)
                                │
                          PostgreSQL (tenants, products, usage)
```

- **Bring your own catalog** — upload CSV/JSON, it is embedded into Pinecone.
- **Bring your own model** — any OpenAI-compatible chat endpoint (DeepSeek by default).
- **One script tag** — drop `widget.js` on any site.
- **Shopify-ready** — also runs as a Shopify app with a theme extension.

## Quick start (Docker)

Requirements: Docker, a [Pinecone](https://www.pinecone.io) API key, and an
OpenAI-compatible LLM key.

```bash
git clone https://github.com/Djioni/tafuta.git && cd tafuta
cp .env.example .env          # fill in the keys — see comments in the file
docker compose up -d --build
curl http://localhost:3001/health
```

Database migrations run automatically on start.

Create a Pinecone index named as `PINECONE_INDEX` with integrated inference
(`llama-text-embed-v2`, dimension 1024) before uploading a catalog.

### 1. Create a tenant (a store)

```bash
docker compose exec api node scripts/create-tenant.js "My Store"
# → { "tenantId": "…", "apiKey": "sk_…", "plan": "enterprise" }
```

### 2. Upload the catalog

CSV columns: `sku`, `name`, `price` are required; `description`, `category`,
`brand`, `currency`, `imageUrl`, `productUrl`, `inStock`, `tags` are optional.
A JSON array of objects with the same keys also works.

```bash
curl -X POST http://localhost:3001/catalog/upload \
  -H "x-internal-secret: $INTERNAL_API_SECRET" \
  -H "x-tenant-id: <tenantId>" \
  -F "file=@products.csv"
```

Check progress with `GET /catalog/status/<jobId>` (same headers).

### 3. Add the search bar to your site

```html
<div id="smart-search"></div>
<script src="https://search.example.com/widget.js?key=sk_…" async></script>
```

The `sk_…` key is publishable: it only grants read-only search.

## Configuration

Every setting is documented in [`.env.example`](.env.example). The ones you must set:

| Variable | Purpose |
| --- | --- |
| `API_BASE_URL` | Public HTTPS URL of your instance |
| `POSTGRES_PASSWORD` | Password for the bundled PostgreSQL |
| `PINECONE_API_KEY`, `PINECONE_INDEX` | Vector search |
| `DEEPSEEK_API_KEY` | LLM key (any OpenAI-compatible endpoint via `DEEPSEEK_BASE_URL`) |
| `INTERNAL_API_SECRET` | Admin secret for catalog management |
| `SHOPIFY_API_SECRET` | Required at boot; any long random string if you don't use Shopify |

Put a reverse proxy (Caddy, Nginx, Traefik) in front of port 3001 for HTTPS.

## Development

```bash
npm ci
npx prisma generate
npm test
npm run start:dev
```

## License

Tafuta is source-available under the [Elastic License 2.0](LICENSE).

You may use, modify and self-host it, including in production for your own
stores. You may **not** offer Tafuta to third parties as a hosted or managed
service, or circumvent license-key functionality. For those uses, contact us for
a commercial license.

Copyright © 2026 DjioniDev SAS — an [Agentic Team AI](https://agentic-team-ai.com) product.
