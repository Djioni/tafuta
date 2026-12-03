/** One row in the shape the existing CSV/JSON ingestion pipeline already accepts. */
export interface CatalogRow {
  sku: string;
  name: string;
  description: string;
  category: string;
  brand: string;
  price: string;
  currency: string;
  imageUrl: string;
  productUrl: string;
  tags: string[];
  inStock: boolean;
}

/** Product line from the bulk JSONL export (no `__parentId`). */
export interface ShopifyProductLine {
  id: string;
  title?: string;
  description?: string;
  productType?: string;
  vendor?: string;
  handle?: string;
  onlineStoreUrl?: string | null;
  status?: string;
  tags?: string[];
  featuredMedia?: { preview?: { image?: { url?: string } } } | null;
  __parentId?: undefined;
}

/** Variant line from the bulk JSONL export (carries `__parentId`). */
export interface ShopifyVariantLine {
  id: string;
  sku?: string | null;
  title?: string;
  price?: string;
  availableForSale?: boolean;
  inventoryQuantity?: number | null;
  __parentId: string;
}

export type ShopifyLine = ShopifyProductLine | ShopifyVariantLine;
