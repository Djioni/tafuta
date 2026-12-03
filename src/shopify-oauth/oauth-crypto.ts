import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verifies the HMAC Shopify appends to OAuth callbacks and webhooks.
 *
 * Shopify signs the query string with the app's client secret: remove `hmac`,
 * sort the remaining parameters, join them as `key=value` pairs, and compare.
 * Without this check anyone could call the callback with a shop of their
 * choosing and have the app treat it as an authorised install.
 */
export function verifyShopifyHmac(
  query: Record<string, string | string[] | undefined>,
  secret: string,
): boolean {
  const provided = typeof query.hmac === 'string' ? query.hmac : '';
  if (!provided) return false;

  const message = Object.keys(query)
    .filter((k) => k !== 'hmac' && k !== 'signature')
    .sort()
    .map((k) => `${k}=${Array.isArray(query[k]) ? (query[k] as string[]).join(',') : query[k]}`)
    .join('&');

  const expected = createHmac('sha256', secret).update(message).digest('hex');
  return safeEqualHex(provided, expected);
}

/** Constant-time compare of two hex digests of the same expected length. */
export function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Signed, stateless nonce for the OAuth `state` parameter.
 *
 * A database-backed nonce would need a row per install attempt and would not
 * survive a request landing on a different instance, so the state carries its
 * own proof: shop + issue time, signed with the app secret.
 */
export function issueState(shop: string, secret: string, nowMs: number): string {
  const payload = `${shop}:${nowMs}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifyState(
  state: string,
  shop: string,
  secret: string,
  nowMs: number,
  maxAgeMs = 10 * 60 * 1000,
): boolean {
  let decoded: string;
  try {
    decoded = Buffer.from(state, 'base64url').toString('utf8');
  } catch {
    return false;
  }

  const parts = decoded.split(':');
  if (parts.length !== 3) return false;
  const [statedShop, issuedAt, sig] = parts;

  // Binding the state to the shop stops a nonce issued for one store being
  // replayed to authorise a different one.
  if (statedShop !== shop) return false;

  const age = nowMs - Number(issuedAt);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return false;

  const expected = createHmac('sha256', secret).update(`${statedShop}:${issuedAt}`).digest('hex');
  return safeEqualHex(sig, expected);
}

/**
 * Signed session for a merchant acting on their own shop.
 *
 * A non-embedded app has no Shopify session token to lean on: the only proof
 * that arrives with a merchant is the HMAC Shopify appends when it opens the
 * app URL, and our own OAuth callback redirect carries no HMAC at all. So the
 * install hands the merchant a signed, shop-bound, expiring token instead, and
 * billing accepts that as the merchant's credential.
 *
 * The payload is prefixed to keep it distinct from an OAuth `state`. Both are
 * signed with the same secret and both travel in URLs, so without the prefix a
 * captured install state would be spendable as a billing session.
 */
const SESSION_PREFIX = 'session';

export function issueSession(shop: string, secret: string, nowMs: number): string {
  const payload = `${SESSION_PREFIX}:${shop}:${nowMs}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

/** Returns the shop the session is good for, or null if it is not valid. */
export function verifySession(
  token: string,
  secret: string,
  nowMs: number,
  maxAgeMs = 24 * 60 * 60 * 1000,
): string | null {
  let decoded: string;
  try {
    decoded = Buffer.from(token, 'base64url').toString('utf8');
  } catch {
    return null;
  }

  const parts = decoded.split(':');
  if (parts.length !== 4) return null;
  const [prefix, shop, issuedAt, sig] = parts;
  if (prefix !== SESSION_PREFIX) return null;

  const age = nowMs - Number(issuedAt);
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) return null;

  const expected = createHmac('sha256', secret).update(`${prefix}:${shop}:${issuedAt}`).digest('hex');
  return safeEqualHex(sig, expected) ? shop : null;
}

/**
 * Double-submit CSRF token for forms authorised by the session cookie.
 *
 * Once the credential travels as a cookie the browser attaches it to any
 * cross-site form post, so the form has to prove it was rendered by us.
 * SameSite=Lax already blocks the cookie on a cross-site POST; this is the
 * second lock, and it holds because the attacker cannot read the HttpOnly
 * session and so cannot derive the token for it.
 */
export function csrfFor(session: string, secret: string): string {
  return createHmac('sha256', secret).update(`csrf:${session}`).digest('hex');
}

export function verifyCsrf(session: string, token: string, secret: string): boolean {
  if (!session || !token) return false;
  return safeEqualHex(token, csrfFor(session, secret));
}

/**
 * Verifies a webhook signature.
 *
 * Different scheme from the OAuth callback above: webhooks are signed over the
 * *raw request body* and the digest is base64, whereas the OAuth callback is
 * signed over the sorted query string as hex. Using either routine in the
 * other's place silently rejects everything.
 */
export function verifyWebhookHmac(rawBody: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!rawBody || !header) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(header, 'base64');
  } catch {
    return false;
  }

  if (provided.length !== expected.length || provided.length === 0) return false;
  return timingSafeEqual(provided, expected);
}
