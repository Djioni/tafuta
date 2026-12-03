import { CatalogRow, ShopifyLine, ShopifyProductLine, ShopifyVariantLine } from './shopify.types';

// Shopify names the sole variant of a single-variant product "Default Title".
// Appending that to the product name would be noise in both the embedding text
// and the storefront result.
const DEFAULT_VARIANT_TITLE = 'Default Title';

function isVariant(line: ShopifyLine): line is ShopifyVariantLine {
  return typeof (line as ShopifyVariantLine).__parentId === 'string';
}

/**
 * Turns a bulk-operation JSONL export into catalog rows.
 *
 * Bulk exports do not nest connections: every variant arrives as its own line
 * carrying `__parentId` pointing back at its product, and lines are not
 * guaranteed to be grouped. So products are indexed first, then variants are
 * attached by parent id.
 *
 * One row per variant, because SKU is the catalog's primary key and each
 * Shopify variant carries its own SKU.
 */
export function mapBulkJsonl(jsonl: string, shopDomain: string, currency: string): CatalogRow[] {
  const products = new Map<string, ShopifyProductLine>();
  const variants: ShopifyVariantLine[] = [];

  for (const line of jsonl.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let parsed: ShopifyLine;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue; // a truncated trailing line must not sink the whole sync
    }

    if (isVariant(parsed)) variants.push(parsed);
    else products.set(parsed.id, parsed);
  }

  const rows: CatalogRow[] = [];

  for (const variant of variants) {
    const product = products.get(variant.__parentId);
    if (!product) continue;

    // Drafts and archived products are not buyable, so indexing them would put
    // unreachable results in front of customers.
    if (product.status && product.status !== 'ACTIVE') continue;

    // SKU is the primary key of the catalog; a variant without one cannot be
    // stored or later updated in place.
    const sku = variant.sku?.trim();
    if (!sku) continue;

    const variantTitle = variant.title?.trim();
    const name = variantTitle && variantTitle !== DEFAULT_VARIANT_TITLE
      ? `${product.title ?? ''} - ${variantTitle}`.trim()
      : (product.title ?? '').trim();

    rows.push({
      sku,
      name,
      description: product.description ?? '',
      category: product.productType ?? '',
      brand: product.vendor ?? '',
      price: variant.price ?? '0',
      currency,
      imageUrl: product.featuredMedia?.preview?.image?.url ?? '',
      // onlineStoreUrl is null while a product is unpublished to the storefront,
      // so fall back to the canonical handle-based URL.
      productUrl: product.onlineStoreUrl || (product.handle ? `https://${shopDomain}/products/${product.handle}` : ''),
      tags: product.tags ?? [],
      inStock: variant.availableForSale ?? false,
    });
  }

  return rows;
}
