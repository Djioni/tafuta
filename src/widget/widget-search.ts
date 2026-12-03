import { Logger } from '@nestjs/common';
import { Response } from 'express';
import { SearchService } from '../search/search.service';
import { ShopifyMcpService } from '../shopify-mcp/shopify-mcp.service';
import { UsageReservation, UsageService } from '../billing/usage.service';
import { logEvent, truncate } from '../observability/events';

const logger = new Logger('WidgetSearch');

const PUBLIC_AI_WINDOW_MS = 24 * 60 * 60 * 1000;

// Timestamps of AI answers served to unattributed (publishable-key) callers
// on this instance. A landing page shares its tenant's allowance pool with
// the store, so the open bar gets its own daily cap: shoppers in the store
// carry attribution and never compete with drive-by Ask clicks. A throttle,
// not accounting — restarts reset it.
const publicAiHits: number[] = [];

function publicAiBudget(): number {
  const raw = Number(process.env.PUBLIC_KEY_AI_PER_DAY ?? 25);
  return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 25;
}

function publicAiAllowed(now = Date.now()): boolean {
  while (publicAiHits.length && now - publicAiHits[0] > PUBLIC_AI_WINDOW_MS) publicAiHits.shift();
  return publicAiHits.length < publicAiBudget();
}

function publicAiRecord(now = Date.now()): void {
  publicAiHits.push(now);
}

/** Test hook: clears the in-memory public AI window. */
export function resetPublicAiWindow(): void {
  publicAiHits.length = 0;
}

export interface WidgetTenant {
  id: string;
  shopDomain?: string | null;
  plan?: string | null;
}

export interface WidgetSearchAttribution {
  /** Pseudonymous identity forwarded to the model provider as `user_id`. */
  providerUserId: string;
  /** Correlates the storefront session across log events; never a customer ID. */
  sessionId: string;
  /** Correlates one search across log events and provider calls. */
  requestId: string;
}

export interface WidgetSearchOptions {
  /** false while the shopper is still typing: retrieve only, no model calls. */
  ai: boolean;
  /** True after the HTTP client closes; abandoned answers are not charged. */
  cancelled?: () => boolean;
  /** Absent for trusted legacy callers (API-key widgets); present for storefront tokens. */
  attribution?: WidgetSearchAttribution;
}

/**
 * A tenant with a Shopify storefront searches that storefront live over MCP;
 * everyone else searches the catalog indexed in Pinecone. Both paths return the
 * same envelope, so the widget cannot tell them apart.
 *
 * `ai` splits the expensive half from the free half. Typing triggers retrieval
 * only — free on the Shopify path, since Shopify runs it — and the model is
 * called once, on submit. Without that split a shopper typing one sentence
 * would spend several full AI searches on the way to asking a single question.
 */
export async function runWidgetSearch(
  search: SearchService,
  mcp: ShopifyMcpService,
  usage: UsageService,
  tenant: WidgetTenant,
  query: string,
  limit: number,
  options: WidgetSearchOptions,
) {
  const startedAt = Date.now();
  // Unattributed AI callers (publishable landing keys) draw from the same
  // pool as the store, so they are capped first — the pool itself is never
  // touched for a capped call.
  const unattributedAi = options.ai && !options.attribution;
  const capped = unattributedAi && !publicAiAllowed();
  let admission: UsageReservation;
  if (capped) {
    admission = {
      allowed: false,
      reservationId: null,
      state: await usage.stateFor(tenant.id, tenant.plan),
    };
  } else if (options.ai) {
    try {
      admission = await usage.reserveAiSearch(tenant.id, tenant.plan);
    } catch (error) {
      // Metering must fail closed for model work, but Shopify retrieval does
      // not depend on it and remains useful to the shopper.
      logger.error(`AI usage reservation failed for ${tenant.id}: ${(error as Error)?.message ?? error}`);
      const state = await usage.stateFor(tenant.id, tenant.plan);
      admission = {
        allowed: false,
        reservationId: null,
        state: { ...state, remaining: 0, exhausted: true },
      };
    }
  } else {
    admission = {
      allowed: false,
      reservationId: null,
      state: await usage.stateFor(tenant.id, tenant.plan),
    };
  }
  const state = admission.state;

  // The allowance caps model calls, not the storefront. A merchant out of
  // searches keeps working search results; only the AI layer stops.
  const useAi = options.ai && admission.allowed;

  // The pseudonym only accompanies model work: retrieval alone sends nothing
  // to the provider, so an unattributed typing request stays exactly as it was.
  const user = options.attribution?.providerUserId;

  try {
    if (tenant.shopDomain) {
      const result = await mcp.search(tenant.shopDomain, query, limit,
        { useNlu: useAi, ...(user ? { user } : {}) });
      return finish(
        { success: true, products: result.products, suggestions: [], meta: { ...result.meta, ai: useAi } },
        result.products,
        () => mcp.describeDetailed(query, result.products, user),
      );
    }

    const { intent, products, startTime } = await search.retrieve(tenant.id, query, undefined, limit,
      { useNlu: useAi, ...(user ? { user } : {}) });
    const envelope = search.envelope(products, intent, startTime, query);
    return finish(
      { ...envelope, meta: { ...envelope.meta, ai: useAi } },
      products,
      () => search.describeDetailed(query, products, user),
    );
  } catch (error) {
    if (admission.reservationId) await usage.releaseAiSearch(admission.reservationId);
    throw error;
  }

  function finish(
    env: Record<string, unknown>,
    products: { name: string; productUrl?: string | null }[],
    describe: () => Promise<{ message: string; aiGenerated: boolean }>,
  ) {
    const meta = (env.meta ?? {}) as Record<string, unknown>;

    // `retrieved` vs `returned` is the pair that matters. The UCP mapper spent
    // a week discarding two thirds of every result set with no error anywhere:
    // Shopify returned 6, the shopper saw 2, and nothing counted either number.
    // `linkable` is the same story for product URLs, which were null for every
    // result — visible only as products a shopper could not click.
    logEvent(logger, 'search', {
      shop: tenant.shopDomain ?? '(no storefront)',
      tenantId: tenant.id,
      plan: state.plan.id,
      query: truncate(query),
      source: (meta.source as string) ?? 'pinecone',
      retrieved: typeof meta.retrieved === 'number' ? meta.retrieved : products.length,
      returned: products.length,
      linkable: products.filter((p) => p.productUrl).length,
      empty: products.length === 0,
      // aiRequested false means the shopper is still typing; the gap between
      // the two is how often merchants run out of allowance mid-session.
      aiRequested: options.ai,
      aiUsed: useAi,
      exhausted: state.exhausted,
      used: state.used,
      limit: state.limit,
      durationMs: Date.now() - startedAt,
      // Correlates one search across the storefront token, this event and the
      // provider call. The random session ID is logged, never the shopper: no
      // IP, customer ID, bearer token or provider pseudonym belongs here.
      requestId: options.attribution?.requestId,
      sessionId: options.attribution?.sessionId,
    });

    let description: Promise<string | null> | undefined;
    const complete = async () => {
      if (!options.ai) return null;
      if (capped) {
        return 'The demo has used its AI answers for today — products still search live, please try again tomorrow.';
      }
      if (!admission.allowed) {
        return `You've used all ${state.limit} AI searches on the ${state.plan.label} plan. Choose a plan to continue using AI search.`;
      }

      if (options.cancelled?.()) {
        if (admission.reservationId) await usage.releaseAiSearch(admission.reservationId);
        return null;
      }

      try {
        const result = await describe();
        if (admission.reservationId) {
          if (options.cancelled?.()) {
            await usage.releaseAiSearch(admission.reservationId);
          } else if (result.aiGenerated) {
            await usage.commitAiSearch(admission.reservationId, tenant.id, state.period);
            if (unattributedAi) publicAiRecord();
          } else {
            await usage.releaseAiSearch(admission.reservationId);
          }
        }
        return result.message;
      } catch (error) {
        if (admission.reservationId) await usage.releaseAiSearch(admission.reservationId);
        throw error;
      }
    };

    return {
      products,
      envelope: { ...env, usage: { plan: state.plan.id, used: state.used, limit: state.limit, exhausted: state.exhausted } },
      describe: () => description ??= complete(),
    };
  }
}

/** Streams products first, then the generated message, as NDJSON. */
export async function streamWidgetSearch(
  search: SearchService,
  mcp: ShopifyMcpService,
  usage: UsageService,
  res: Response,
  tenant: WidgetTenant,
  query: string,
  limit: number,
  options: WidgetSearchOptions,
) {
  let clientClosed = false;
  res.once('close', () => { clientClosed = true; });
  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  const write = (frame: unknown) => {
    res.write(JSON.stringify(frame) + '\n');
    res.flushHeaders?.();
  };

  try {
    const { envelope, describe } = await runWidgetSearch(
      search, mcp, usage, tenant, query, limit,
      { ...options, cancelled: () => clientClosed },
    );
    if (clientClosed) {
      await describe();
      return;
    }
    write({ type: 'products', ...envelope });

    const message = await describe();
    if (!clientClosed && message !== null) write({ type: 'message', message });
  } catch (err) {
    if (!clientClosed) write({ type: 'error', success: false, error: err?.message ?? 'Search failed' });
  } finally {
    if (!res.writableEnded) res.end();
  }
}
