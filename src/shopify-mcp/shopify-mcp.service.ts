import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NluService } from '../search/nlu.service';
import { ResponseService } from '../search/response.service';
import { PROFILE_VERSION, UCP_VERSION } from './ucp-profile';
import { mapUcpProducts, SearchProduct, UcpProduct } from './shopify-mcp.mapper';
import { normaliseStorefrontDomain } from '../shopify/shop-domain';
import { ProductUrlService } from './product-url.service';
import { CatalogVocabularyService, CatalogVocabulary } from './catalog-vocabulary.service';

// Shopify's reference profile, used when this service has no public URL of its
// own — Shopify must be able to fetch the profile, so localhost will not do.
/** Budget words that carry no number for a price filter to anchor on. */
const BUDGET_WORDS =
  /\b(cheap|budget|affordable|inexpensive|low[- ]cost|bon march[eé]|pas cher|abordable)\b/i;

const FALLBACK_PROFILE_URL =
  `https://shopify.dev/ucp/agent-profiles/${UCP_VERSION}/valid-with-capabilities.json`;

@Injectable()
export class ShopifyMcpService {
  private readonly logger = new Logger(ShopifyMcpService.name);
  private readonly profileUrl: string;

  constructor(
    private config: ConfigService,
    private nlu: NluService,
    private response: ResponseService,
    private productUrls: ProductUrlService,
    private vocabulary: CatalogVocabularyService,
  ) {
    const configured = this.config.get<string>('UCP_AGENT_PROFILE_URL') || FALLBACK_PROFILE_URL;
    // Version the URL so Shopify's cache cannot serve a superseded profile.
    this.profileUrl = configured.includes('?')
      ? configured
      : `${configured}?v=${PROFILE_VERSION}`;
  }

  /**
   * Natural-language search against a merchant's live Shopify catalog.
   *
   * Retrieval is Shopify's; the intent extraction, price/stock filtering and
   * the written response are ours. Nothing is indexed or stored, so prices and
   * stock cannot go stale.
   */
  async search(shopDomain: string, query: string, limit = 10, options: { useNlu?: boolean; user?: string } = {}) {
    const startTime = Date.now();
    const shop = normaliseStorefrontDomain(shopDomain);

    // Same optimisation as the indexed path: the NLU only yields price/stock
    // filters, so it is skipped when the query cannot contain one, and runs
    // concurrently with retrieval otherwise.
    // useNlu === false means the shopper is still typing: Shopify's retrieval
    // is free, so browsing costs nothing until they submit.
    const useNlu = options.useNlu !== false;
    const [intent, retrieved, vocab] = await Promise.all([
      useNlu && this.hasConstraintSignal(query)
        ? this.nlu.extractIntent(query, options.user)
        : Promise.resolve({ searchQuery: query, filters: {} as Record<string, unknown> }),
      this.searchCatalog(shop, query, limit),
      // Cached for hours, so this is one Admin call per shop per session rather
      // than per search, and it runs alongside retrieval either way.
      useNlu ? this.vocabulary.forShop(shop) : Promise.resolve(null),
    ]);

    const filters = this.withBudget(query, intent.filters, vocab);
    let products = this.applyFilters(retrieved, filters);

    // An inferred budget is a guess, not something the shopper typed, so it
    // must never be the reason they see nothing. Capping "a gift for someone
    // who hikes, cheap" at the catalogue's lower band emptied the results
    // outright — worse than the expensive boots it was meant to replace.
    if (!products.length && filters !== intent.filters) {
      products = this.applyFilters(retrieved, intent.filters);
    }

    let rescuedBy: string | undefined;

    // Shopify's retrieval is lexical, so a shopper describing what they want
    // in a sentence often matches nothing even when the store stocks it. Ask
    // the model for the words the catalogue would actually use and try again.
    // Only on a submitted question: retrieval is free, this retry is not.
    if (!products.length && useNlu) {
      const rescue = await this.retryWithSuggestedTerms(
        shop, query, limit, filters, vocab,
        filters === intent.filters ? undefined : intent.filters,
        options.user,
      );
      if (rescue) {
        products = rescue.products;
        rescuedBy = rescue.term;
      }
    }

    return {
      success: true,
      products,
      meta: {
        query,
        shop,
        source: 'shopify-mcp',
        totalResults: products.length,
        retrieved: retrieved.length,
        responseTime: Date.now() - startTime,
        ...(rescuedBy ? { rescuedBy } : {}),
      },
      intent,
    };
  }

  /**
   * Second attempt after an empty result, using terms the model expects the
   * catalogue to contain.
   *
   * Every term is tried and the survivors are pooled, rather than returning on
   * the first term that yields anything. Stopping early looks like it saves a
   * call, but a describing query spans several product types at once: "something
   * warm for a winter trip under 120" is answered by a fleece, a beanie, gloves
   * and a base layer, and the first term the model offers is usually one of
   * them. Production showed exactly that — the first rewrite returned four
   * jackets, the price filter cut them to a single 99 rain jacket, and the
   * shopper was told the store carried nothing warm while a 29 merino beanie
   * and an 89 fleece sat unqueried.
   *
   * Filters are applied per term, so a term whose hits are all filtered out
   * contributes nothing and the next term still gets its turn.
   */
  private async retryWithSuggestedTerms(
    shop: string,
    query: string,
    limit: number,
    filters: Record<string, unknown>,
    vocab: CatalogVocabulary | null,
    rawFilters?: Record<string, unknown>,
    user?: string,
  ): Promise<{ products: SearchProduct[]; term: string } | null> {
    const terms = await this.response.suggestSearchTerms(query, 6, vocab, user);
    if (!terms.length) return null;

    const pooled: SearchProduct[] = [];
    const seen = new Set<string>();
    const winners: string[] = [];

    for (const term of terms) {
      const retrieved = await this.searchCatalog(shop, term, limit).catch(() => [] as SearchProduct[]);
      let products = this.applyFilters(retrieved, filters);
      // Relax the inferred cap for this term rather than contributing nothing:
      // a term that only found dearer stock still beats an empty answer.
      if (!products.length && rawFilters) products = this.applyFilters(retrieved, rawFilters);
      if (!products.length) continue;

      winners.push(term);
      for (const product of products) {
        // The same product legitimately answers several terms; show it once.
        if (seen.has(product.sku)) continue;
        seen.add(product.sku);
        pooled.push(product);
      }
      if (pooled.length >= limit) break;
    }

    if (!pooled.length) {
      this.logger.log(`"${query}" found nothing on ${shop}; ${terms.length} rewrites also missed`);
      return null;
    }

    const products = pooled.slice(0, limit);
    this.logger.log(
      `"${query}" found nothing; rewrites [${winners.join(', ')}] returned ${products.length} from ${shop}`,
    );
    return { products, term: winners.join(', ') };
  }

  async describe(query: string, products: SearchProduct[], user?: string) {
    return this.response.generate(query, products, user);
  }

  async describeDetailed(query: string, products: SearchProduct[], user?: string) {
    return this.response.generateDetailed(query, products, user);
  }

  /** Raw catalog retrieval, mapped into the shared product shape. */
  async searchCatalog(shopDomain: string, query: string, limit = 10): Promise<SearchProduct[]> {
    const shop = normaliseStorefrontDomain(shopDomain);
    // limit lives under catalog.pagination, not catalog. Placing it at the top
    // level is silently ignored and every search returns Shopify's default of
    // 10 — which then inflates both the widget and the message prompt.
    const result = await this.callTool(shop, 'search_catalog', {
      catalog: { query, pagination: { limit } },
    });

    const products = (result?.products ?? []) as UcpProduct[];

    // UCP gives no product URL, so the handles come from the Admin API. One
    // batched call per page of results, cached, and non-fatal if it fails.
    const urls = await this.productUrls.urlsFor(
      shop,
      products.map((p) => p.id).filter(Boolean),
    );

    const mapped = mapUcpProducts(products, urls);
    this.logger.log(
      `Shopify MCP returned ${products.length} products from ${shop}; ` +
        `${mapped.length} mapped, ${urls.size} linkable`,
    );
    return mapped;
  }

  private async callTool(shop: string, name: string, args: Record<string, unknown>) {
    const response = await fetch(`https://${shop}/api/ucp/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // The server may reply as JSON or as an SSE stream depending on the
        // tool, so both are advertised.
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: { meta: { 'ucp-agent': { profile: this.profileUrl } }, ...args },
        },
      }),
    });

    if (!response.ok) {
      throw new BadRequestException(
        `Shopify MCP ${response.status}: ${(await response.text()).slice(0, 200)}`,
      );
    }

    const payload = await response.json();

    if (payload.error) {
      // profile_unreachable is the common setup mistake and says nothing about
      // the query, so it is called out rather than reported as a search failure.
      const code = payload.error?.data?.code;
      const hint = code === 'profile_unreachable'
        ? ` — Shopify could not fetch the agent profile at ${this.profileUrl}; it must be publicly reachable over HTTPS`
        : '';
      throw new BadRequestException(`Shopify MCP error: ${payload.error.message}${hint}`);
    }

    // structuredContent is the parsed payload; the text block carries the same
    // JSON as a string for clients that cannot read structured output.
    const structured = payload.result?.structuredContent;
    if (structured) return structured;

    const text = payload.result?.content?.[0]?.text;
    return text ? JSON.parse(text) : null;
  }

  /**
   * Shopify ranks and returns; price and stock constraints are enforced here
   * because the NLU produces them and UCP's own filtering is not guaranteed to
   * cover the same ground.
   */
  private applyFilters(products: SearchProduct[], filters: Record<string, unknown>): SearchProduct[] {
    const min = filters.minPrice != null ? Number(filters.minPrice) : null;
    const max = filters.maxPrice != null ? Number(filters.maxPrice) : null;
    const inStock = typeof filters.inStock === 'boolean' ? filters.inStock : null;

    return products.filter((p) => {
      if (min != null && p.price < min) return false;
      if (max != null && p.price > max) return false;
      if (inStock != null && p.inStock !== inStock) return false;
      return true;
    });
  }

  /**
   * "cheap" carries no number, so nothing could ever filter on it and the
   * shopper asking for something cheap was shown the shop's 219 boots. What
   * counts as cheap is a property of the catalogue, not a constant — a shop of
   * keyrings and a shop of watches disagree — so the threshold comes from the
   * shop's own lower price band. An explicit number in the query always wins.
   */
  private withBudget(
    query: string,
    filters: Record<string, unknown>,
    vocab: CatalogVocabulary | null,
  ): Record<string, unknown> {
    if (filters.maxPrice !== undefined) return filters;
    if (!vocab?.cheapThreshold || !BUDGET_WORDS.test(query)) return filters;

    this.logger.log(`"${query}" reads as a budget query; capping at ${vocab.cheapThreshold}`);
    return { ...filters, maxPrice: vocab.cheapThreshold };
  }

  private hasConstraintSignal(query: string): boolean {
    return (
      /\d/.test(query) ||
      /\b(in|out of)\s+stock\b|\bavailable\b/i.test(query) ||
      // A budget does not have to carry a number. "a gift for someone who
      // hikes, cheap" skipped the NLU entirely for want of a digit, so no
      // price filter was ever applied and the shopper was shown 219 boots.
      BUDGET_WORDS.test(query)
    );
  }

}
