import { Injectable, Logger } from '@nestjs/common';
import { NluService } from './nlu.service';
import { ResponseService } from './response.service';
import { PineconeService } from '../pinecone/pinecone.service';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);

  constructor(
    private nlu: NluService,
    private response: ResponseService,
    private pinecone: PineconeService,
    private prisma: PrismaService,
  ) {}

  /**
   * Everything up to and including the ranked products. Split out from
   * search() because the products are ready roughly a second before the
   * generated message, and the streaming endpoint sends them straight away
   * rather than holding them behind the copywriting call.
   */
  async retrieve(
    tenantId: string,
    query: string,
    filters?: Record<string, unknown>,
    limit = 10,
    options: { useNlu?: boolean; user?: string } = {},
  ) {
    const startTime = Date.now();

    // 1 + 2. The NLU call exists only to pull price/stock filters out of the
    // query, and embedding the raw query retrieves as well as embedding the
    // NLU-cleaned one, so the two no longer chain: they run concurrently.
    // When the query carries no constraint signal there is nothing for the NLU
    // to find, so that call is skipped altogether.
    // useNlu === false means the shopper is still typing: retrieve only, and
    // spend nothing on the model until they actually submit.
    const useNlu = options.useNlu !== false;
    const [intent, vector] = await Promise.all([
      useNlu && this.hasConstraintSignal(query)
        ? this.nlu.extractIntent(query, options.user)
        : Promise.resolve({ searchQuery: query, filters: {} }),
      this.pinecone.embedQuery(query),
    ]);

    // 3. Build Pinecone metadata filter
    const metadataFilter = this.buildFilter({
      ...intent.filters,
      ...filters,
    });

    // 4. Query Pinecone
    this.logger.log(`Querying Pinecone: tenantId=${tenantId}, filter=${JSON.stringify(metadataFilter)}`);
    const results = await this.pinecone.query(tenantId, vector, limit, metadataFilter);
    this.logger.log(`Pinecone returned ${results.matches?.length || 0} matches`);

    // 5. Get full product data from PostgreSQL
    const skus = (results.matches || []).map(
      (m) => (m.metadata as Record<string, unknown>)?.sku as string,
    ).filter(Boolean);
    this.logger.log(`SKUs from Pinecone: ${JSON.stringify(skus)}`);

    const products = skus.length > 0
      ? await this.prisma.product.findMany({
          where: { tenantId, sku: { in: skus } },
        })
      : [];
    this.logger.log(`Products from DB: ${products.length}`);

    // Sort products in the same order as Pinecone results
    const skuOrder = new Map(skus.map((sku, i) => [sku, i]));
    products.sort((a, b) => (skuOrder.get(a.sku) ?? 0) - (skuOrder.get(b.sku) ?? 0));

    return { intent, products, startTime };
  }

  /** The generated sentence. Depends on the products, so it always runs last. */
  async describe(query: string, products: { name: string; price: number; currency: string }[], user?: string) {
    return this.response.generate(query, products, user);
  }

  async describeDetailed(query: string, products: { name: string; price: number; currency: string }[], user?: string) {
    return this.response.generateDetailed(query, products, user);
  }

  /** Non-streaming search: retrieve, then describe. Response shape unchanged. */
  async search(tenantId: string, query: string, filters?: Record<string, unknown>, limit = 10) {
    const { intent, products, startTime } = await this.retrieve(tenantId, query, filters, limit);
    const message = await this.describe(query, products);
    return { ...this.envelope(products, intent, startTime, query), message };
  }

  envelope(
    products: Awaited<ReturnType<SearchService['retrieve']>>['products'],
    intent: { searchQuery: string; filters: Record<string, unknown> },
    startTime: number,
    query: string,
  ) {
    return {
      success: true,
      products: products.map((p) => ({
        sku: p.sku,
        name: p.name,
        price: p.price,
        currency: p.currency,
        imageUrl: p.imageUrl,
        productUrl: p.productUrl,
        inStock: p.inStock,
        attributes: p.attributes,
      })),
      suggestions: this.generateSuggestions(products, intent),
      meta: {
        query,
        totalResults: products.length,
        responseTime: Date.now() - startTime,
      },
    };
  }

  // Only a digit ("under 150", "below 60 eur") or explicit stock wording can
  // produce a filter under the NLU prompt's rules. Anything else would spend
  // ~900ms to return an empty filter set.
  private hasConstraintSignal(query: string): boolean {
    return /\d/.test(query) || /\b(in|out of)\s+stock\b|\bavailable\b/i.test(query);
  }

  private buildFilter(filters: Record<string, unknown>): Record<string, unknown> | undefined {
    const pineconeFilter: Record<string, unknown> = {};
    if (filters.category != null && filters.category !== '') pineconeFilter.category = { $eq: filters.category };
    if (filters.brand != null && filters.brand !== '') pineconeFilter.brand = { $eq: filters.brand };
    if (filters.minPrice != null || filters.maxPrice != null) {
      const priceFilter: Record<string, number> = {};
      if (filters.minPrice != null) priceFilter.$gte = Number(filters.minPrice);
      if (filters.maxPrice != null) priceFilter.$lte = Number(filters.maxPrice);
      if (Object.keys(priceFilter).length > 0) pineconeFilter.price = priceFilter;
    }
    if (filters.inStock != null && typeof filters.inStock === 'boolean') pineconeFilter.inStock = { $eq: filters.inStock };
    return Object.keys(pineconeFilter).length > 0 ? pineconeFilter : undefined;
  }

  /**
   * Narrowing suggestions taken from the catalogue itself: the other
   * categories the matched products belong to. No invented phrasing — an
   * empty list when the results give nothing real to suggest.
   */
  private generateSuggestions(
    products: Array<{ category?: string | null }>,
    intent: { filters: Record<string, unknown> },
  ): string[] {
    const current = String(intent.filters.category ?? '').toLowerCase();
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of products) {
      const c = p.category?.trim();
      if (!c || c.toLowerCase() === current || seen.has(c.toLowerCase())) continue;
      seen.add(c.toLowerCase());
      out.push(c);
      if (out.length === 3) break;
    }
    return out;
  }

  /**
   * Type-ahead: product names from this tenant's own catalogue that contain
   * what the shopper typed. A database lookup, no model call, nothing metered.
   */
  async suggest(tenantId: string, q: string, limit = 5): Promise<string[]> {
    const term = q.trim();
    if (term.length < 2) return [];
    const rows = await this.prisma.product.findMany({
      where: {
        tenantId,
        OR: [
          { name: { contains: term, mode: 'insensitive' } },
          { brand: { contains: term, mode: 'insensitive' } },
          { category: { contains: term, mode: 'insensitive' } },
        ],
      },
      select: { name: true },
      orderBy: { inStock: 'desc' },
      take: limit * 3,
    });
    const names: string[] = [];
    for (const { name } of rows) {
      if (!names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
      if (names.length === limit) break;
    }
    return names;
  }
}
