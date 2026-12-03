import { mapBulkJsonl } from './shopify.mapper';

const PRODUCT = {
  id: 'gid://shopify/Product/1',
  title: 'Trail Jacket',
  description: 'Waterproof shell for hiking',
  productType: 'Outerwear',
  vendor: 'SummitCo',
  handle: 'trail-jacket',
  onlineStoreUrl: 'https://acme.myshopify.com/products/trail-jacket',
  status: 'ACTIVE',
  tags: ['waterproof', 'hiking'],
  featuredMedia: { preview: { image: { url: 'https://cdn.shopify.com/jacket.jpg' } } },
};

const line = (o: unknown) => JSON.stringify(o);

describe('mapBulkJsonl', () => {
  it('joins variants to their product through __parentId', () => {
    const jsonl = [
      line(PRODUCT),
      line({ id: 'gid://shopify/ProductVariant/11', sku: 'TJ-S', title: 'Small', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
      line({ id: 'gid://shopify/ProductVariant/12', sku: 'TJ-M', title: 'Medium', price: '199.00', availableForSale: false, __parentId: 'gid://shopify/Product/1' }),
    ].join('\n');

    const rows = mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR');

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      sku: 'TJ-S',
      name: 'Trail Jacket - Small',
      description: 'Waterproof shell for hiking',
      category: 'Outerwear',
      brand: 'SummitCo',
      price: '199.00',
      currency: 'EUR',
      imageUrl: 'https://cdn.shopify.com/jacket.jpg',
      productUrl: 'https://acme.myshopify.com/products/trail-jacket',
      tags: ['waterproof', 'hiking'],
      inStock: true,
    });
    expect(rows[1].sku).toBe('TJ-M');
    expect(rows[1].inStock).toBe(false);
  });

  // Bulk exports do not guarantee a variant follows its parent.
  it('handles variants appearing before their product', () => {
    const jsonl = [
      line({ id: 'gid://shopify/ProductVariant/11', sku: 'TJ-S', title: 'Small', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
      line(PRODUCT),
    ].join('\n');

    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')).toHaveLength(1);
  });

  it('does not append Shopify\'s "Default Title" to single-variant products', () => {
    const jsonl = [
      line(PRODUCT),
      line({ id: 'gid://shopify/ProductVariant/11', sku: 'TJ-1', title: 'Default Title', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
    ].join('\n');

    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')[0].name).toBe('Trail Jacket');
  });

  it('skips draft and archived products', () => {
    const jsonl = [
      line({ ...PRODUCT, id: 'gid://shopify/Product/2', status: 'DRAFT' }),
      line({ id: 'gid://shopify/ProductVariant/21', sku: 'DRAFT-1', price: '10', availableForSale: true, __parentId: 'gid://shopify/Product/2' }),
    ].join('\n');

    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')).toEqual([]);
  });

  // SKU is the catalog primary key; a row without one cannot be upserted.
  it('skips variants with no SKU', () => {
    const jsonl = [
      line(PRODUCT),
      line({ id: 'gid://shopify/ProductVariant/11', sku: null, price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
      line({ id: 'gid://shopify/ProductVariant/12', sku: '   ', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
    ].join('\n');

    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')).toEqual([]);
  });

  it('falls back to the handle URL when the product is unpublished', () => {
    const jsonl = [
      line({ ...PRODUCT, onlineStoreUrl: null }),
      line({ id: 'gid://shopify/ProductVariant/11', sku: 'TJ-S', title: 'Default Title', price: '199.00', availableForSale: true, __parentId: 'gid://shopify/Product/1' }),
    ].join('\n');

    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')[0].productUrl)
      .toBe('https://acme.myshopify.com/products/trail-jacket');
  });

  it('tolerates missing optional fields and a truncated final line', () => {
    const jsonl = [
      line({ id: 'gid://shopify/Product/3', title: 'Bare', status: 'ACTIVE' }),
      line({ id: 'gid://shopify/ProductVariant/31', sku: 'BARE-1', price: '5.00', __parentId: 'gid://shopify/Product/3' }),
      '{"id":"gid://shopify/ProductVar',
    ].join('\n');

    const rows = mapBulkJsonl(jsonl, 'acme.myshopify.com', 'USD');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sku: 'BARE-1', name: 'Bare', description: '', category: '', brand: '',
      imageUrl: '', productUrl: '', tags: [], inStock: false, currency: 'USD',
    });
  });

  it('drops variants whose parent product is absent from the export', () => {
    const jsonl = line({ id: 'gid://shopify/ProductVariant/99', sku: 'ORPHAN', price: '1', __parentId: 'gid://shopify/Product/404' });
    expect(mapBulkJsonl(jsonl, 'acme.myshopify.com', 'EUR')).toEqual([]);
  });
});
