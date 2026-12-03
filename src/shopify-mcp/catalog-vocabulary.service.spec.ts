import { CatalogVocabularyService } from './catalog-vocabulary.service';

const SHOP = 'acme.myshopify.com';

describe('CatalogVocabularyService', () => {
  const config = { get: jest.fn(() => '2026-07') };
  const tokens = { accessTokenFor: jest.fn(async () => 'shpat_token') };
  let service: CatalogVocabularyService;

  /** Prices ascending, so the cheap threshold is predictable. */
  function respond(types: string[], tags: string[], prices: number[]) {
    return jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          shop: {
            productTypes: { edges: types.map((t) => ({ node: t })) },
            productTags: { edges: tags.map((t) => ({ node: t })) },
          },
          products: {
            edges: prices.map((p) => ({
              node: { priceRangeV2: { minVariantPrice: { amount: String(p) } } },
            })),
          },
        },
      }),
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CatalogVocabularyService(config as any, tokens as any);
  });

  it('returns the shop\'s own types and tags', async () => {
    global.fetch = respond(['Footwear', 'Jackets'], ['warm', 'gift'], [29, 89, 219]) as never;

    const vocab = await service.forShop(SHOP);

    expect(vocab?.types).toEqual(['Footwear', 'Jackets']);
    expect(vocab?.tags).toEqual(['warm', 'gift']);
  });

  // A fixed number cannot work across a shop selling 20 keyrings and one
  // selling 4000 watches, so "cheap" is read off this catalogue's own prices.
  it('derives a cheap threshold from the catalogue, not a constant', async () => {
    global.fetch = respond([], [], [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]) as never;

    const vocab = await service.forShop(SHOP);

    expect(vocab?.minPrice).toBe(10);
    expect(vocab?.maxPrice).toBe(100);
    expect(vocab?.cheapThreshold).toBe(40);
  });

  // Admin API 2026-07 dropped PRICE from ProductSortKeys; the request failed with
  // "Argument 'sortKey' on Field 'products' has an invalid value (PRICE)" and every
  // shop fell back to guessing. Prices are sorted client-side, so no sort is needed.
  it('asks for the price sample without a PRICE sort key', async () => {
    global.fetch = respond([], [], [10]) as never;

    await service.forShop(SHOP);

    const body = JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.query).not.toMatch(/sortKey:\s*PRICE/);
  });

  it('drops blank types and tags rather than passing empty words to the prompt', async () => {
    global.fetch = respond(['Footwear', '', '  '], ['gift', ''], [10]) as never;

    const vocab = await service.forShop(SHOP);

    expect(vocab?.types).toEqual(['Footwear']);
    expect(vocab?.tags).toEqual(['gift']);
  });

  it('reads a shop once and serves the rest from cache', async () => {
    const fetchMock = respond(['Footwear'], [], [10]);
    global.fetch = fetchMock as never;

    await service.forShop(SHOP);
    await service.forShop(SHOP);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Losing the vocabulary costs better rewrites, never the search itself.
  it('returns null rather than throwing when the catalogue cannot be read', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 }) as never;
    await expect(service.forShop(SHOP)).resolves.toBeNull();

    tokens.accessTokenFor.mockRejectedValueOnce(new Error('no active installation'));
    await expect(service.forShop('other.myshopify.com')).resolves.toBeNull();
  });

  it('treats a GraphQL errors array as a failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ errors: [{ message: 'Access denied' }] }),
    }) as never;

    await expect(service.forShop(SHOP)).resolves.toBeNull();
  });

  it('copes with a catalogue that has no priced products', async () => {
    global.fetch = respond(['Footwear'], ['gift'], []) as never;

    const vocab = await service.forShop(SHOP);

    expect(vocab?.cheapThreshold).toBeNull();
    expect(vocab?.types).toEqual(['Footwear']);
  });
});
