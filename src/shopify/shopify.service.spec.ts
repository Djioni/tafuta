import { ShopifyService } from './shopify.service';

describe('ShopifyService.fetchCatalog', () => {
  let service: ShopifyService;
  let fetchMock: jest.Mock;

  const config = {
    get: jest.fn((key: string) =>
      key === 'SHOPIFY_POLL_INTERVAL_MS' ? '1' : undefined),
  };

  const JSONL = [
    JSON.stringify({ id: 'gid://shopify/Product/1', title: 'Trail Jacket', status: 'ACTIVE', handle: 'trail-jacket', vendor: 'SummitCo', productType: 'Outerwear' }),
    JSON.stringify({ id: 'gid://shopify/ProductVariant/11', sku: 'TJ-S', title: 'Small', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
  ].join('\n');

  const gql = (data: unknown) => ({ ok: true, json: async () => ({ data }) });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ShopifyService(config as any, {} as any, {} as any);

    fetchMock = jest.fn()
      .mockResolvedValueOnce(gql({ shop: { currencyCode: 'GBP' } }))
      .mockResolvedValueOnce(gql({ bulkOperationRunQuery: { bulkOperation: { id: 'gid://shopify/BulkOperation/9', status: 'CREATED' }, userErrors: [] } }))
      .mockResolvedValueOnce(gql({ bulkOperation: { status: 'RUNNING', objectCount: 1 } }))
      .mockResolvedValueOnce(gql({ bulkOperation: { status: 'COMPLETED', url: 'https://storage.shopify.com/bulk-9.jsonl' } }))
      .mockResolvedValueOnce({ ok: true, text: async () => JSONL });
    global.fetch = fetchMock as never;
  });

  it('polls until COMPLETED, downloads the JSONL and maps it', async () => {
    const rows = await service.fetchCatalog('acme', 'shpat_test');

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sku: 'TJ-S', name: 'Trail Jacket - Small', currency: 'GBP' });
    // 2 GraphQL setup calls + 2 polls + 1 download
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock.mock.calls[4][0]).toBe('https://storage.shopify.com/bulk-9.jsonl');
  });

  it('targets the pinned API version and sends the access token header', async () => {
    await service.fetchCatalog('acme', 'shpat_test');

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://acme.myshopify.com/admin/api/2026-07/graphql.json');
    expect(init.headers['X-Shopify-Access-Token']).toBe('shpat_test');
    expect(init.method).toBe('POST');
  });

  it('accepts a bare shop name, a full domain or a URL', async () => {
    for (const input of ['acme', 'acme.myshopify.com', 'https://acme.myshopify.com/admin']) {
      fetchMock.mockClear();
      fetchMock
        .mockResolvedValueOnce(gql({ shop: { currencyCode: 'GBP' } }))
        .mockResolvedValueOnce(gql({ bulkOperationRunQuery: { bulkOperation: { id: 'x' }, userErrors: [] } }))
        .mockResolvedValueOnce(gql({ bulkOperation: { status: 'COMPLETED', url: 'https://x/f.jsonl' } }))
        .mockResolvedValueOnce({ ok: true, text: async () => JSONL });

      await service.fetchCatalog(input, 'shpat_test');
      expect(fetchMock.mock.calls[0][0]).toContain('https://acme.myshopify.com/admin/api/');
    }
  });

  it('surfaces bulk-query userErrors instead of hanging', async () => {
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(gql({ shop: { currencyCode: 'EUR' } }))
      .mockResolvedValueOnce(gql({ bulkOperationRunQuery: { bulkOperation: null, userErrors: [{ field: 'query', message: 'invalid field' }] } }));
    global.fetch = fetchMock as never;

    await expect(service.fetchCatalog('acme', 'shpat_test')).rejects.toThrow(/invalid field/);
  });

  it('raises a clear error when the operation FAILS', async () => {
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(gql({ shop: { currencyCode: 'EUR' } }))
      .mockResolvedValueOnce(gql({ bulkOperationRunQuery: { bulkOperation: { id: 'y' }, userErrors: [] } }))
      .mockResolvedValueOnce(gql({ bulkOperation: { status: 'FAILED', errorCode: 'ACCESS_DENIED' } }));
    global.fetch = fetchMock as never;

    await expect(service.fetchCatalog('acme', 'shpat_test')).rejects.toThrow(/ACCESS_DENIED/);
  });

  it('reports HTTP failures with the status code', async () => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'Invalid API key or access token' });
    global.fetch = fetchMock as never;

    await expect(service.fetchCatalog('acme', 'bad-token')).rejects.toThrow(/401/);
  });
});
