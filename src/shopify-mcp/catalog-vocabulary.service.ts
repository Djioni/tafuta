import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TokenService } from '../shopify-oauth/token.service';

/**
 * The words a shop's own catalogue actually uses.
 *
 * The rewrite that rescues an empty search was guessing. Asked for terms to
 * retry "a gift for someone who hikes, cheap" against, the model offered
 * "hiking socks" and "trekking poles" — the shop sells no socks, and poles are
 * its expensive end — while a 29 beanie, 34 dry bags and a 42 first aid kit
 * went unqueried. It had never seen the catalogue, so it answered from what a
 * hiking shop generally stocks rather than what this one does.
 *
 * Product types and tags are exactly that missing context, they are small
 * enough to put in a prompt, and `read_products` already covers them.
 */
@Injectable()
export class CatalogVocabularyService {
  private readonly logger = new Logger(CatalogVocabularyService.name);
  private readonly apiVersion: string;

  // A catalogue's shape changes when a merchant adds a product line, not
  // between two searches. Six hours keeps a busy shop to a handful of lookups
  // while still following a merchant who reorganises their store today.
  private readonly cache = new Map<string, { vocab: CatalogVocabulary; expiresAt: number }>();
  private static readonly TTL_MS = 6 * 60 * 60 * 1000;

  // Enough to describe a catalogue, small enough that the rewrite prompt stays
  // cheap and the model does not lose the query among the vocabulary.
  private static readonly MAX_TYPES = 25;
  private static readonly MAX_TAGS = 60;

  constructor(
    private config: ConfigService,
    private tokens: TokenService,
  ) {
    this.apiVersion = this.config.get<string>('SHOPIFY_API_VERSION') || '2026-07';
  }

  /**
   * Never throws. A shop whose vocabulary cannot be read still gets the old
   * guessing behaviour, which is worse but not broken.
   */
  async forShop(shopDomain: string): Promise<CatalogVocabulary | null> {
    const hit = this.cache.get(shopDomain);
    if (hit && hit.expiresAt > Date.now()) return hit.vocab;

    try {
      const vocab = await this.fetch(shopDomain);
      this.cache.set(shopDomain, { vocab, expiresAt: Date.now() + CatalogVocabularyService.TTL_MS });
      this.logger.log(
        `Catalogue vocabulary for ${shopDomain}: ${vocab.types.length} types, ` +
          `${vocab.tags.length} tags, prices ${vocab.minPrice}-${vocab.maxPrice}`,
      );
      return vocab;
    } catch (err) {
      this.logger.warn(
        `Could not read catalogue vocabulary for ${shopDomain}: ${(err as Error).message}. ` +
          `Rewrites will fall back to guessing.`,
      );
      return null;
    }
  }

  private async fetch(shopDomain: string): Promise<CatalogVocabulary> {
    const accessToken = await this.tokens.accessTokenFor(shopDomain);

    // productTypes and productTags are shop-level aggregates, so this is one
    // cheap call rather than a walk over the catalogue. The price sample is
    // what lets a wordless "cheap" become a real threshold: without a number
    // in the query there is otherwise nothing to filter on. No sortKey: PRICE
    // was removed from ProductSortKeys in 2026-07 and prices are sorted below.
    const query = `query($types: Int!, $tags: Int!) {
      shop {
        productTypes(first: $types) { edges { node } }
        productTags(first: $tags) { edges { node } }
      }
      products(first: 100) {
        edges { node { priceRangeV2 { minVariantPrice { amount } } } }
      }
    }`;

    const response = await fetch(`https://${shopDomain}/admin/api/${this.apiVersion}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': accessToken },
      body: JSON.stringify({
        query,
        variables: {
          types: CatalogVocabularyService.MAX_TYPES,
          tags: CatalogVocabularyService.MAX_TAGS,
        },
      }),
    });

    if (!response.ok) throw new Error(`Admin API answered ${response.status}`);

    const body = (await response.json()) as {
      data?: {
        shop?: {
          productTypes?: { edges?: { node?: string }[] };
          productTags?: { edges?: { node?: string }[] };
        };
        products?: { edges?: { node?: { priceRangeV2?: { minVariantPrice?: { amount?: string } } } }[] };
      };
      errors?: { message?: string }[];
    };

    if (body.errors?.length) throw new Error(body.errors.map((e) => e.message).join('; '));

    const types = (body.data?.shop?.productTypes?.edges ?? [])
      .map((e) => e?.node)
      .filter((t): t is string => Boolean(t && t.trim()));

    const tags = (body.data?.shop?.productTags?.edges ?? [])
      .map((e) => e?.node)
      .filter((t): t is string => Boolean(t && t.trim()));

    const prices = (body.data?.products?.edges ?? [])
      .map((e) => Number(e?.node?.priceRangeV2?.minVariantPrice?.amount))
      .filter((n) => Number.isFinite(n) && n > 0)
      .sort((a, b) => a - b);

    return {
      types,
      tags,
      minPrice: prices.length ? Math.round(prices[0]) : null,
      maxPrice: prices.length ? Math.round(prices[prices.length - 1]) : null,
      // The point below which this shop's own stock counts as cheap. A fixed
      // number cannot work across a shop selling 20 keyrings and one selling
      // 4000 watches, so it comes from the catalogue rather than a constant.
      cheapThreshold: prices.length ? Math.round(percentile(prices, 0.3)) : null,
    };
  }
}

export interface CatalogVocabulary {
  types: string[];
  tags: string[];
  minPrice: number | null;
  maxPrice: number | null;
  cheapThreshold: number | null;
}

function percentile(sorted: number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[index];
}
