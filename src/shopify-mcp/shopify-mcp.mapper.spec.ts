import { mapUcpProducts, toMajorUnits, UcpProduct } from './shopify-mcp.mapper';

// Trimmed from a real allbirds.com search_catalog response.
const REAL: UcpProduct = {
  id: 'gid://shopify/Product/7215632023632',
  title: "Men's Wool Runner NZ Mid Waterproof - Natural Black",
  description: { html: 'Downpours happen.' },
  url: 'https://www.allbirds.com/products/mens-wool-runner-nz-mid-waterproof',
  handle: 'mens-wool-runner-nz-mid-waterproof',
  price_range: { min: { amount: 16000, currency: 'USD' }, max: { amount: 16000, currency: 'USD' } },
  media: [{ type: 'image', url: 'https://cdn.shopify.com/left.png' }],
  tags: ['waterproof'],
  variants: [
    { id: 'v1', sku: 'A12023M080', title: '8', price: { amount: 16000, currency: 'USD' }, availability: { available: true } },
  ],
};

describe('toMajorUnits', () => {
  // UCP quotes ISO 4217 minor units: 16000 USD minor = $160.00.
  it('converts two-decimal currencies', () => {
    expect(toMajorUnits({ amount: 16000, currency: 'USD' })).toBe(160);
    expect(toMajorUnits({ amount: 600, currency: 'EUR' })).toBe(6);
    expect(toMajorUnits({ amount: 2599, currency: 'GBP' })).toBe(25.99);
  });

  // Dividing by 100 here would under-price by 100x.
  it('does not divide zero-decimal currencies', () => {
    expect(toMajorUnits({ amount: 2500, currency: 'JPY' })).toBe(2500);
  });

  it('handles missing or malformed money safely', () => {
    expect(toMajorUnits(undefined)).toBe(0);
    expect(toMajorUnits({ amount: 100, currency: 'NOTACURRENCY' })).toBe(1);
  });
});

describe('mapUcpProducts', () => {
  it('maps a real search_catalog product into the shared payload shape', () => {
    expect(mapUcpProducts([REAL])).toEqual([{
      sku: 'A12023M080',
      name: "Men's Wool Runner NZ Mid Waterproof - Natural Black",
      price: 160,
      currency: 'USD',
      imageUrl: 'https://cdn.shopify.com/left.png',
      productUrl: 'https://www.allbirds.com/products/mens-wool-runner-nz-mid-waterproof',
      inStock: true,
      attributes: { tags: ['waterproof'] },
    }]);
  });

  // Showing the sold-out SKU would misrepresent a product that is buyable.
  it('prefers a purchasable variant over a sold-out one', () => {
    const product: UcpProduct = { ...REAL, variants: [
      { id: 'v1', sku: 'SOLD-OUT', price: { amount: 100, currency: 'USD' }, availability: { available: false } },
      { id: 'v2', sku: 'IN-STOCK', price: { amount: 200, currency: 'USD' }, availability: { available: true } },
    ]};

    const [row] = mapUcpProducts([product]);
    expect(row.sku).toBe('IN-STOCK');
    expect(row.price).toBe(2);
  });

  it('falls back to a sold-out variant when nothing is purchasable', () => {
    const product: UcpProduct = { ...REAL, variants: [
      { id: 'v1', sku: 'SOLD-OUT', price: { amount: 100, currency: 'USD' }, availability: { available: false } },
    ]};

    const [row] = mapUcpProducts([product]);
    expect(row.sku).toBe('SOLD-OUT');
    expect(row.inStock).toBe(false);
  });

  // Requiring a SKU used to drop these on the floor. Shopify's UCP payload
  // omits sku for any variant whose merchant never typed one into the admin,
  // and production logged "returned 6 products" while showing the shopper 2.
  it('keeps a product whose variant has no SKU, keyed by the variant GID', () => {
    const rows = mapUcpProducts([
      { ...REAL, variants: [{ id: 'gid://shopify/ProductVariant/9', price: { amount: 1, currency: 'USD' } }] },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].sku).toBe('gid://shopify/ProductVariant/9');
  });

  it('skips only a product with no variants at all', () => {
    expect(mapUcpProducts([{ ...REAL, variants: [] }])).toEqual([]);
  });

  // UCP returns neither url nor handle, so without the resolved map every
  // result reaches the widget unlinkable and a shopper cannot open it.
  it('takes the storefront URL from the resolved handle map', () => {
    const urls = new Map([['gid://shopify/Product/1', 'https://acme.myshopify.com/products/tee']]);
    const product: UcpProduct = {
      id: 'gid://shopify/Product/1',
      variants: [{ id: 'v1', sku: 'TEE', price: { amount: 100, currency: 'USD' } }],
    };

    expect(mapUcpProducts([product], urls)[0].productUrl)
      .toBe('https://acme.myshopify.com/products/tee');
  });

  it('leaves productUrl null when the handle could not be resolved', () => {
    const product: UcpProduct = {
      id: 'gid://shopify/Product/unknown',
      variants: [{ id: 'v1', sku: 'TEE', price: { amount: 100, currency: 'USD' } }],
    };

    expect(mapUcpProducts([product], new Map())[0].productUrl).toBeNull();
  });

  it('falls back to price_range when a variant carries no price', () => {
    const product: UcpProduct = { ...REAL, variants: [{ id: 'v1', sku: 'X', availability: { available: true } }] };
    expect(mapUcpProducts([product])[0].price).toBe(160);
  });

  it('ignores non-image media and tolerates missing fields', () => {
    const product: UcpProduct = {
      id: 'p', media: [{ type: 'video', url: 'https://cdn/v.mp4' }],
      variants: [{ id: 'v', sku: 'S', price: { amount: 500, currency: 'USD' }, availability: { available: true } }],
    };
    expect(mapUcpProducts([product])[0]).toMatchObject({
      sku: 'S', name: '', imageUrl: null, productUrl: null, attributes: null, price: 5,
    });
  });

  it('returns an empty list for an empty or missing response', () => {
    expect(mapUcpProducts([])).toEqual([]);
    expect(mapUcpProducts(undefined as never)).toEqual([]);
  });
});
