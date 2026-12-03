import { ShopifyMcpService } from './shopify-mcp.service';

describe('ShopifyMcpService', () => {
  let service: ShopifyMcpService;
  let fetchMock: jest.Mock;

  const config = { get: jest.fn(() => undefined) };
  const nlu = { extractIntent: jest.fn() };
  // Handle resolution is exercised in product-url.service.spec; here it just
  // has to not be the thing under test.
  const productUrls = { urlsFor: jest.fn(async () => new Map<string, string>()) };
  // Vocabulary lookup is exercised in catalog-vocabulary.service.spec; null is
  // the "could not read the catalogue" path, which must still search.
  const vocabulary = { forShop: jest.fn(async (): Promise<any> => null) };
  const response = {
    generate: jest.fn().mockResolvedValue('msg'),
    suggestSearchTerms: jest.fn().mockResolvedValue([]),
  };

  const PRODUCTS = [
    { id: 'p1', title: 'Cheap Tee', price_range: { min: { amount: 1000, currency: 'USD' } },
      variants: [{ id: 'v1', sku: 'CHEAP', price: { amount: 1000, currency: 'USD' }, availability: { available: true } }] },
    { id: 'p2', title: 'Pricey Coat', price_range: { min: { amount: 30000, currency: 'USD' } },
      variants: [{ id: 'v2', sku: 'PRICEY', price: { amount: 30000, currency: 'USD' }, availability: { available: false } }] },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ShopifyMcpService(config as any, nlu as any, response as any, productUrls as any, vocabulary as any);
    fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: { structuredContent: { products: PRODUCTS } } }),
    });
    global.fetch = fetchMock as never;
  });

  const bodyOf = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  // Shopify silently ignores a top-level limit and returns its default of 10.
  it('sends limit under catalog.pagination', async () => {
    nlu.extractIntent.mockResolvedValue({ searchQuery: 'x', filters: {} });
    await service.search('acme.myshopify.com', 'tee', 3);

    expect(bodyOf().params.arguments.catalog).toEqual({ query: 'tee', pagination: { limit: 3 } });
  });

  it('posts to the shop UCP endpoint with an agent profile', async () => {
    await service.search('allbirds.com', 'tee', 5);

    expect(fetchMock.mock.calls[0][0]).toBe('https://allbirds.com/api/ucp/mcp');
    expect(bodyOf().params.arguments.meta['ucp-agent'].profile).toMatch(/^https:\/\//);
  });

  it('applies NLU price filters that Shopify did not enforce', async () => {
    nlu.extractIntent.mockResolvedValue({ searchQuery: 'tee', filters: { maxPrice: 100 } });
    const result = await service.search('acme', 'tee under 100 dollars', 10);

    expect(result.products.map((p) => p.sku)).toEqual(['CHEAP']);
    expect(result.meta.retrieved).toBe(2);
    expect(result.meta.totalResults).toBe(1);
  });

  it('applies an inStock filter', async () => {
    nlu.extractIntent.mockResolvedValue({ searchQuery: 'coat', filters: { inStock: true } });
    const result = await service.search('acme', 'coat in stock', 10);
    expect(result.products.map((p) => p.sku)).toEqual(['CHEAP']);
  });

  // Same optimisation as the indexed path: no number, no possible filter.
  it('skips the NLU when the query carries no constraint signal', async () => {
    await service.search('acme', 'wool shoes', 5);
    expect(nlu.extractIntent).not.toHaveBeenCalled();
  });

  it('explains a profile_unreachable error rather than blaming the query', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ error: { message: 'UCP discovery failed', data: { code: 'profile_unreachable' } } }),
    });

    await expect(service.search('acme', 'tee', 5)).rejects.toThrow(/publicly reachable over HTTPS/);
  });

  it('refuses an internal host', async () => {
    await expect(service.search('169.254.169.254', 'tee', 5)).rejects.toThrow(/not a valid storefront domain/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ShopifyMcpService rescue on an empty result', () => {
  let service: ShopifyMcpService;
  let fetchMock: jest.Mock;
  const config = { get: jest.fn(() => undefined) };
  const nlu = { extractIntent: jest.fn() };
  const productUrls = { urlsFor: jest.fn(async () => new Map<string, string>()) };
  // Vocabulary lookup is exercised in catalog-vocabulary.service.spec; null is
  // the "could not read the catalogue" path, which must still search.
  const vocabulary = { forShop: jest.fn(async (): Promise<any> => null) };
  const response = { generate: jest.fn(), suggestSearchTerms: jest.fn() };

  const HIT = [{ id: 'p1', title: 'The Multi-managed Snowboard',
    price_range: { min: { amount: 62995, currency: 'USD' } },
    variants: [{ id: 'v1', sku: 'S1', price: { amount: 62995, currency: 'USD' }, availability: { available: true } }] }];

  function product(sku: string, title: string, minor: number) {
    return {
      id: `gid://shopify/Product/${sku}`,
      title,
      price_range: { min: { amount: minor, currency: 'USD' } },
      variants: [{ id: `v-${sku}`, sku, price: { amount: minor, currency: 'USD' }, availability: { available: true } }],
    };
  }

  /** Returns nothing for every query except the ones named. */
  function catalogueThatOnlyKnows(...known: string[]) {
    return jest.fn().mockImplementation((_url: string, init: any) => {
      const q = JSON.parse(init.body).params.arguments.catalog.query;
      const products = known.includes(q) ? HIT : [];
      return Promise.resolve({ ok: true, json: async () => ({ result: { structuredContent: { products } } }) });
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ShopifyMcpService(config as any, nlu as any, response as any, productUrls as any, vocabulary as any);
    nlu.extractIntent.mockResolvedValue({ searchQuery: 'x', filters: {} });
  });

  // Shopify's search is lexical, so a described need misses even when the shop
  // stocks the thing. The shopper reads that as the AI failing.
  it('retries with suggested terms and reports which one worked', async () => {
    fetchMock = catalogueThatOnlyKnows('snowboard');
    global.fetch = fetchMock as never;
    response.suggestSearchTerms.mockResolvedValue(['board', 'snowboard']);

    const r = await service.search('acme.myshopify.com', 'a beginner friendly board', 5);

    expect(r.products).toHaveLength(1);
    expect(r.meta.rescuedBy).toBe('snowboard');
  });

  // A describing query spans several product types at once. Stopping at the
  // first term that hit told a shopper the store carried nothing warm while a
  // cheaper fleece and beanie sat unqueried behind the next two terms.
  it('pools results across every suggested term instead of stopping at the first', async () => {
    const byTerm: Record<string, any[]> = {
      fleece: [product('F1', 'Grid Fleece Hoodie', 8900)],
      beanie: [product('B1', 'Merino Beanie', 2900)],
      gloves: [product('G1', 'Softshell Gloves', 3900)],
    };
    global.fetch = jest.fn().mockImplementation((_url: string, init: any) => {
      const q = JSON.parse(init.body).params.arguments.catalog.query;
      return Promise.resolve({
        ok: true,
        json: async () => ({ result: { structuredContent: { products: byTerm[q] ?? [] } } }),
      });
    }) as never;
    response.suggestSearchTerms.mockResolvedValue(['fleece', 'beanie', 'gloves']);

    const r = await service.search('acme.myshopify.com', 'something warm', 6);

    expect(r.products.map((p: any) => p.sku).sort()).toEqual(['B1', 'F1', 'G1']);
    expect(r.meta.rescuedBy).toBe('fleece, beanie, gloves');
  });

  // "cheap" carries no number, so nothing could filter on it and the shopper
  // asking for something cheap was shown the shop's 219 boots.
  it('caps a wordless budget query at the catalogue\'s own cheap threshold', async () => {
    const cheap = product('B1', 'Merino Beanie', 2900);
    const dear = product('P1', 'Carbon Poles', 10900);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: { structuredContent: { products: [cheap, dear] } } }),
    }) as never;
    response.suggestSearchTerms.mockResolvedValue(['beanie']);
    vocabulary.forShop.mockResolvedValue({ types: [], tags: [], minPrice: 29, maxPrice: 399, cheapThreshold: 45 });

    const r = await service.search('acme.myshopify.com', 'a gift for a hiker, cheap', 6);

    expect(r.products.map((p: any) => p.sku)).toEqual(['B1']);
  });

  it('hands the catalogue vocabulary to the rewrite', async () => {
    global.fetch = catalogueThatOnlyKnows('beanie') as never;
    response.suggestSearchTerms.mockResolvedValue(['beanie']);
    const vocab = { types: ['Accessories'], tags: ['gift'], minPrice: 29, maxPrice: 399, cheapThreshold: 45 };
    vocabulary.forShop.mockResolvedValue(vocab);

    await service.search('acme.myshopify.com', 'something for a hiker', 6);

    expect(response.suggestSearchTerms).toHaveBeenCalledWith('something for a hiker', 6, vocab, undefined);
  });

  it('shows a product answering two terms only once', async () => {
    const both = [product('F1', 'Grid Fleece Hoodie', 8900)];
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: { structuredContent: { products: both } } }),
    }) as never;
    response.suggestSearchTerms.mockResolvedValue(['fleece', 'midlayer']);

    const r = await service.search('acme.myshopify.com', 'something warm', 6);

    expect(r.products).toHaveLength(1);
  });

  it('leaves a successful first search alone', async () => {
    fetchMock = catalogueThatOnlyKnows('a beginner friendly board');
    global.fetch = fetchMock as never;

    const r = await service.search('acme.myshopify.com', 'a beginner friendly board', 5);

    expect(r.products).toHaveLength(1);
    expect(r.meta.rescuedBy).toBeUndefined();
    expect(response.suggestSearchTerms).not.toHaveBeenCalled();
  });

  // Retrieval is free while typing; the rewrite costs a model call.
  it('does not rewrite while the shopper is still typing', async () => {
    fetchMock = catalogueThatOnlyKnows('snowboard');
    global.fetch = fetchMock as never;

    const r = await service.search('acme.myshopify.com', 'a beginner friendly board', 5, { useNlu: false });

    expect(r.products).toHaveLength(0);
    expect(response.suggestSearchTerms).not.toHaveBeenCalled();
  });

  it('reports an honest empty result when the rewrites also miss', async () => {
    fetchMock = catalogueThatOnlyKnows('nothing-matches-this');
    global.fetch = fetchMock as never;
    response.suggestSearchTerms.mockResolvedValue(['board', 'ski']);

    const r = await service.search('acme.myshopify.com', 'a beginner friendly board', 5);

    expect(r.products).toHaveLength(0);
    expect(r.meta.rescuedBy).toBeUndefined();
  });
});
