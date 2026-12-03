/** Shape of one product in a UCP `search_catalog` response. */
export interface UcpMoney { amount: number; currency: string }

export interface UcpProduct {
  id: string;
  title?: string;
  description?: { html?: string };
  url?: string;
  handle?: string;
  price_range?: { min?: UcpMoney; max?: UcpMoney };
  media?: { type?: string; url?: string }[];
  tags?: string[];
  categories?: unknown[];
  variants?: {
    id: string;
    sku?: string;
    title?: string;
    price?: UcpMoney;
    availability?: { available?: boolean };
  }[];
}

/** The payload shape the widget and search API already consume. */
export interface SearchProduct {
  sku: string;
  name: string;
  price: number;
  currency: string;
  imageUrl: string | null;
  productUrl: string | null;
  inStock: boolean;
  attributes: Record<string, unknown> | null;
}

/**
 * UCP quotes money in ISO 4217 *minor units*: {"amount":16000,"currency":"USD"}
 * is $160.00. Dividing by 100 is wrong for zero-decimal currencies such as JPY,
 * so the exponent comes from Intl rather than a hardcoded constant.
 */
export function toMajorUnits(money: UcpMoney | undefined): number {
  if (!money || typeof money.amount !== 'number') return 0;

  let fractionDigits = 2;
  try {
    fractionDigits = new Intl.NumberFormat('en', {
      style: 'currency',
      currency: money.currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    // Unknown currency code — fall back to the two-decimal majority.
  }

  return money.amount / 10 ** fractionDigits;
}

/**
 * `urlByProductId` carries storefront URLs resolved from the Admin API — UCP
 * itself returns neither `url` nor `handle`, so without it nothing is linkable.
 * It is optional so a resolution failure degrades to unlinked results rather
 * than failing the search.
 */
export function mapUcpProducts(
  products: UcpProduct[],
  urlByProductId?: Map<string, string>,
): SearchProduct[] {
  const mapped: SearchProduct[] = [];

  for (const product of products ?? []) {
    const variants = product.variants ?? [];
    // Prefer a purchasable variant: showing an out-of-stock SKU when a sibling
    // size is available would misrepresent the product as unavailable.
    const variant =
      variants.find((v) => v.availability?.available) ?? variants[0];

    // A stable per-variant key is needed to key analytics and cart actions on.
    // It used to require `sku` — but Shopify's UCP payload omits sku for most
    // variants (a merchant who never typed one into the admin has none), and
    // requiring it silently dropped those products on the floor: production
    // logged "Shopify MCP returned 6 products" while the shopper was shown 2.
    // The variant GID is always present and just as stable, so it stands in.
    if (!variant) continue;
    const key = variant.sku || variant.id;
    if (!key) continue;

    const money = variant.price ?? product.price_range?.min;
    const image = (product.media ?? []).find((m) => m.type === 'image' && m.url);

    mapped.push({
      sku: key,
      name: product.title ?? '',
      price: toMajorUnits(money),
      currency: money?.currency ?? '',
      imageUrl: image?.url ?? null,
      productUrl: product.url ?? urlByProductId?.get(product.id) ?? null,
      inStock: variants.some((v) => v.availability?.available === true),
      attributes: product.tags?.length ? { tags: product.tags } : null,
    });
  }

  return mapped;
}
