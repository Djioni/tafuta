/**
 * Plan limits.
 *
 * The trial is metered by usage, not by time: a time-boxed trial lets a
 * merchant run unlimited AI searches while paying nothing, so acquisition cost
 * has no ceiling. A search allowance caps it exactly.
 *
 * Only AI searches count. Retrieval alone costs nothing on the Shopify path —
 * Shopify runs it — so browsing stays free and unmetered.
 */
export interface Plan {
  id: string;
  label: string;
  priceUsd: number | null;
  aiSearches: number | null;
  /** Trial allowance is for the lifetime of the install; paid plans reset monthly. */
  monthly: boolean;
}

export const PLANS: Record<string, Plan> = {
  trial:      { id: 'trial',      label: 'Trial',      priceUsd: 0,    aiSearches: 50,    monthly: false },
  starter:    { id: 'starter',    label: 'Starter',    priceUsd: 19,   aiSearches: 1000,  monthly: true },
  growth:     { id: 'growth',     label: 'Growth',     priceUsd: 49,   aiSearches: 5000,  monthly: true },
  pro:        { id: 'pro',        label: 'Pro',        priceUsd: 99,   aiSearches: 15000, monthly: true },
  enterprise: { id: 'enterprise', label: 'Enterprise', priceUsd: null, aiSearches: null,  monthly: true },
};

export const DEFAULT_PLAN = PLANS.trial;

export function planFor(id: string | null | undefined): Plan {
  return PLANS[id ?? ''] ?? DEFAULT_PLAN;
}

/**
 * The counter bucket a plan is metered in. A trial has one lifetime bucket;
 * paid plans get one per calendar month, so an allowance resets without a job
 * having to run.
 */
export function periodFor(plan: Plan, now: Date): string {
  if (!plan.monthly) return 'trial';
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}
