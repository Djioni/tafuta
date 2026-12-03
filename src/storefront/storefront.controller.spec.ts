import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { StorefrontSearchDto, WidgetSearchDto } from './dto/storefront-search.dto';

describe('storefront search request validation', () => {
  async function errors<T extends object>(type: new () => T, body: object) {
    return validate(plainToInstance(type, body));
  }

  it('accepts a bounded search from a permanent Shopify domain', async () => {
    await expect(errors(StorefrontSearchDto, {
      shop: 'merchant-store.myshopify.com', query: 'warm boots', limit: 12, ai: true,
    })).resolves.toHaveLength(0);
  });

  it.each([
    [{ shop: 'merchant.example.com', query: 'boots' }, 'shop'],
    [{ shop: 'merchant.myshopify.com', query: 'x' }, 'query'],
    [{ shop: 'merchant.myshopify.com', query: 'x'.repeat(501) }, 'query'],
    [{ shop: 'merchant.myshopify.com', query: 'boots', limit: 0 }, 'limit'],
    [{ shop: 'merchant.myshopify.com', query: 'boots', limit: 13 }, 'limit'],
    [{ shop: 'merchant.myshopify.com', query: 'boots', limit: 2.5 }, 'limit'],
    [{ shop: 'merchant.myshopify.com', query: 'boots', ai: 'true' }, 'ai'],
  ])('rejects invalid public input %#', async (body, property) => {
    const result = await errors(StorefrontSearchDto, body);
    expect(result.map((error) => error.property)).toContain(property);
  });

  it('applies the same query, limit and AI constraints to API-key widgets', async () => {
    await expect(errors(WidgetSearchDto, { query: 'boots', limit: 1, ai: false }))
      .resolves.toHaveLength(0);
    const result = await errors(WidgetSearchDto, { query: '', limit: 20, ai: 1 });
    expect(result.map((error) => error.property).sort()).toEqual(['ai', 'limit', 'query']);
  });
});
