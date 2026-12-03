import { ProductUrlService } from './product-url.service';

const SHOP = 'acme.myshopify.com';
const GID = 'gid://shopify/Product/1';

describe('ProductUrlService', () => {
  const config = { get: jest.fn(() => '2026-07') };
  const tokens = { accessTokenFor: jest.fn(async () => 'shpat_token') };
  let service: ProductUrlService;
  let fetchMock: jest.Mock;

  function respond(nodes: unknown[]) {
    return jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: { nodes } }),
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ProductUrlService(config as any, tokens as any);
  });

  it('builds a storefront URL from the handle the Admin API returns', async () => {
    fetchMock = respond([{ id: GID, handle: 'tee' }]);
    global.fetch = fetchMock as never;

    const urls = await service.urlsFor(SHOP, [GID]);

    expect(urls.get(GID)).toBe(`https://${SHOP}/products/tee`);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://${SHOP}/admin/api/2026-07/graphql.json`,
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Shopify-Access-Token': 'shpat_token' }),
      }),
    );
  });

  // A shop with many results would otherwise pay one Admin call per product,
  // and the Admin API is rate limited per shop.
  it('resolves every id in a single batched call', async () => {
    const second = 'gid://shopify/Product/2';
    fetchMock = respond([{ id: GID, handle: 'tee' }, { id: second, handle: 'cap' }]);
    global.fetch = fetchMock as never;

    const urls = await service.urlsFor(SHOP, [GID, second, GID]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urls.size).toBe(2);
  });

  it('serves a repeat lookup from cache without calling the Admin API again', async () => {
    fetchMock = respond([{ id: GID, handle: 'tee' }]);
    global.fetch = fetchMock as never;

    await service.urlsFor(SHOP, [GID]);
    const again = await service.urlsFor(SHOP, [GID]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(again.get(GID)).toBe(`https://${SHOP}/products/tee`);
  });

  // Links are a bonus on top of the results; losing them must never cost the
  // shopper the search itself.
  it('degrades to no links rather than failing the search', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 }) as never;
    await expect(service.urlsFor(SHOP, [GID])).resolves.toEqual(new Map());

    tokens.accessTokenFor.mockRejectedValueOnce(new Error('no active installation'));
    await expect(service.urlsFor(SHOP, [GID])).resolves.toEqual(new Map());
  });

  it('reports a GraphQL errors array as a failure rather than caching nothing', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ errors: [{ message: 'Access denied' }] }),
    }) as never;

    await expect(service.urlsFor(SHOP, [GID])).resolves.toEqual(new Map());
  });

  it('skips a node the Admin API could not resolve', async () => {
    global.fetch = respond([null, { id: GID, handle: 'tee' }]) as never;

    const urls = await service.urlsFor(SHOP, [GID, 'gid://shopify/Product/gone']);

    expect(urls.size).toBe(1);
    expect(urls.get(GID)).toBe(`https://${SHOP}/products/tee`);
  });
});
