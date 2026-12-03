# Tafuta — AI search agent for e-commerce

Tafuta turns a product catalog (CSV or JSON) into a natural-language search bar.
A shopper types *"waterproof running shoes under 100€"*, Tafuta understands the
intent, retrieves matching products by meaning, and answers in one sentence with
clickable results.

- **Bring your own catalog** — upload CSV/JSON, it is embedded into Pinecone.
- **Bring your own model** — any OpenAI-compatible chat endpoint (DeepSeek by default).
- **One script tag** — drop `widget.js` on any site.
- **Shopify-ready** — also runs as a Shopify app with a theme extension.

> Don't want to host it? Tafuta is available fully managed — see
> [Hosted Tafuta](#hosted-tafuta).

## How it works

```
 Shopper ──► widget.js ──► Tafuta API ──► NLU (intent, filters)
                                │
                                ├──► Pinecone (semantic retrieval, one namespace per tenant)
                                └──► LLM (one-sentence answer, streamed)
                                │
                          PostgreSQL (tenants, products, usage)
```

## Quick start (Docker)

Requirements: Docker, a [Pinecone](https://www.pinecone.io) API key, and an
OpenAI-compatible LLM key.

```bash
git clone https://github.com/<you>/tafuta.git && cd tafuta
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

## Hosted Tafuta

Prefer not to run servers? DjioniDev operates Tafuta for you:

- **Shopify** — install *Tafuta: AI Search Bar* from the Shopify App Store.
- **Any website** — managed cloud hosting, updates and support on a yearly plan.

Contact: hello@agentic-team-ai.com

## License

Tafuta is source-available under the [Elastic License 2.0](LICENSE).

You may use, modify and self-host it, including in production for your own
stores. You may **not** offer Tafuta to third parties as a hosted or managed
service, or circumvent license-key functionality. For those uses, contact us for
a commercial license.

Copyright © 2026 DjioniDev SAS.
