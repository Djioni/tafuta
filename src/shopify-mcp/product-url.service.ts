import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TokenService } from '../shopify-oauth/token.service';

/**
 * Turns the product GIDs that UCP returns into storefront URLs.
 *
 * Shopify's `search_catalog` response carries no `url` and no `handle` — only
 * `gid://shopify/Product/123` — and a storefront does not serve a product by
 * numeric id. So every result reached the widget with productUrl null, the
 * widget correctly refused to render a link that goes nowhere, and a shopper
 * could see a product but never open it. For a search app that is the entire
 * conversion path.
 *
 * The handle comes from the Admin API, which is what `read_products` is for.
 * One batched call per search covers every product in the page of results.
 */
@Injectable()
export class ProductUrlService {
  private readonly logger = new Logger(ProductUrlService.name);
  private readonly apiVersion: string;

  // Handles effectively never change, and a stale one still resolves because
  // Shopify redirects an old handle to the current product. An hour keeps a
  // busy shop to one lookup per product without pinning memory for long.
  private readonly cache = new Map<string, { handle: string; expiresAt: number }>();
  private static readonly TTL_MS = 60 * 60 * 1000;

  constructor(
    private config: ConfigService,
    private tokens: TokenService,
  ) {
    this.apiVersion = this.config.get<string>('SHOPIFY_API_VERSION') || '2026-07';
  }

  /**
   * Maps product GID -> storefront URL. Never throws: a search that cannot
   * resolve handles is still a useful search, just without links, so a failure
   * here degrades to the previous behaviour instead of failing the request.
   */
  async urlsFor(shopDomain: string, productGids: string[]): Promise<Map<string, string>> {
    const urls = new Map<string, string>();
    const now = Date.now();
    const missing: string[] = [];

    for (const gid of new Set(productGids)) {
      const hit = this.cache.get(gid);
      if (hit && hit.expiresAt > now) urls.set(gid, this.storefrontUrl(shopDomain, hit.handle));
      else missing.push(gid);
    }

    if (!missing.length) return urls;

    try {
      const handles = await this.fetchHandles(shopDomain, missing);
      for (const [gid, handle] of handles) {
        this.cache.set(gid, { handle, expiresAt: now + ProductUrlService.TTL_MS });
        urls.set(gid, this.storefrontUrl(shopDomain, handle));
      }
    } catch (err) {
      this.logger.warn(
        `Could not resolve product handles for ${shopDomain}: ${(err as Error).message}. ` +
          `Results will render without links.`,
      );
    }

    return urls;
  }

  private storefrontUrl(shopDomain: string, handle: string): string {
    return `https://${shopDomain}/products/${handle}`;
  }

  private async fetchHandles(shopDomain: string, gids: string[]): Promise<Map<string, string>> {
    const accessToken = await this.tokens.accessTokenFor(shopDomain);

    // onlineStoreUrl is null while a product is unpublished; the handle-based
    // URL still resolves for a preview, so the handle is the reliable field.
    const query = `query($ids: [ID!]!) {
      nodes(ids: $ids) { ... on Product { id handle } }
    }`;

    const response = await fetch(`https://${shopDomain}/admin/api/${this.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': accessToken,
      },
      body: JSON.stringify({ query, variables: { ids: gids } }),
    });

    if (!response.ok) {
      throw new Error(`Admin API answered ${response.status}`);
    }

    const body = (await response.json()) as {
      data?: { nodes?: ({ id?: string; handle?: string } | null)[] };
      errors?: { message?: string }[];
    };

    if (body.errors?.length) {
      throw new Error(body.errors.map((e) => e.message).join('; '));
    }

    const handles = new Map<string, string>();
    for (const node of body.data?.nodes ?? []) {
      if (node?.id && node.handle) handles.set(node.id, node.handle);
    }
    return handles;
  }
}
