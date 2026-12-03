import { createHmac } from 'node:crypto';
import { issueSession, issueState, verifySession, verifyShopifyHmac, verifyState } from './oauth-crypto';

const SECRET = 'shpss_test_secret';

function sign(params: Record<string, string>): Record<string, string> {
  const message = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join('&');
  return { ...params, hmac: createHmac('sha256', SECRET).update(message).digest('hex') };
}

describe('verifyShopifyHmac', () => {
  const base = { code: 'abc123', shop: 'acme.myshopify.com', state: 'xyz', timestamp: '1337178173' };

  it('accepts a correctly signed callback', () => {
    expect(verifyShopifyHmac(sign(base), SECRET)).toBe(true);
  });

  // Without this the callback would accept any shop an attacker names.
  it('rejects a tampered parameter', () => {
    const signed = sign(base);
    expect(verifyShopifyHmac({ ...signed, shop: 'evil.myshopify.com' }, SECRET)).toBe(false);
    expect(verifyShopifyHmac({ ...signed, code: 'stolen' }, SECRET)).toBe(false);
  });

  it('rejects a missing or malformed hmac', () => {
    expect(verifyShopifyHmac(base, SECRET)).toBe(false);
    expect(verifyShopifyHmac({ ...base, hmac: '' }, SECRET)).toBe(false);
    expect(verifyShopifyHmac({ ...base, hmac: 'nothex' }, SECRET)).toBe(false);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyShopifyHmac(sign(base), 'wrong_secret')).toBe(false);
  });

  it('is order-independent, since query order is not guaranteed', () => {
    const signed = sign(base);
    const shuffled = { hmac: signed.hmac, timestamp: base.timestamp, shop: base.shop, state: base.state, code: base.code };
    expect(verifyShopifyHmac(shuffled, SECRET)).toBe(true);
  });

  it('ignores extra parameters Shopify appends, once signed with them', () => {
    const withHost = sign({ ...base, host: 'YWNtZS5teXNob3BpZnkuY29t' });
    expect(verifyShopifyHmac(withHost, SECRET)).toBe(true);
  });
});

describe('state nonce', () => {
  const NOW = 1_700_000_000_000;
  const SHOP = 'acme.myshopify.com';

  it('round-trips a freshly issued state', () => {
    expect(verifyState(issueState(SHOP, SECRET, NOW), SHOP, SECRET, NOW + 1000)).toBe(true);
  });

  // A nonce issued for one store must not authorise another.
  it('rejects a state replayed against a different shop', () => {
    expect(verifyState(issueState(SHOP, SECRET, NOW), 'other.myshopify.com', SECRET, NOW)).toBe(false);
  });

  it('expires after ten minutes', () => {
    const state = issueState(SHOP, SECRET, NOW);
    expect(verifyState(state, SHOP, SECRET, NOW + 9 * 60 * 1000)).toBe(true);
    expect(verifyState(state, SHOP, SECRET, NOW + 11 * 60 * 1000)).toBe(false);
  });

  it('rejects a state from the future', () => {
    expect(verifyState(issueState(SHOP, SECRET, NOW), SHOP, SECRET, NOW - 5000)).toBe(false);
  });

  it('rejects a forged or corrupted state', () => {
    expect(verifyState(issueState(SHOP, SECRET, 'other-secret' as never), SHOP, SECRET, NOW)).toBe(false);
    expect(verifyState('not-base64!!', SHOP, SECRET, NOW)).toBe(false);
    expect(verifyState(Buffer.from(`${SHOP}:${NOW}:deadbeef`).toString('base64url'), SHOP, SECRET, NOW)).toBe(false);
    expect(verifyState('', SHOP, SECRET, NOW)).toBe(false);
  });

  it('rejects a state signed with a different secret', () => {
    expect(verifyState(issueState(SHOP, 'other_secret', NOW), SHOP, SECRET, NOW)).toBe(false);
  });
});

describe('merchant session', () => {
  const SHOP = 'acme.myshopify.com';
  const NOW = 1_700_000_000_000;

  it('round-trips and returns the shop it was issued for', () => {
    expect(verifySession(issueSession(SHOP, SECRET, NOW), SECRET, NOW)).toBe(SHOP);
  });

  it('expires after its window', () => {
    const t = issueSession(SHOP, SECRET, NOW);
    expect(verifySession(t, SECRET, NOW + 23 * 60 * 60 * 1000)).toBe(SHOP);
    expect(verifySession(t, SECRET, NOW + 25 * 60 * 60 * 1000)).toBeNull();
  });

  it('rejects a different secret, a forgery and junk', () => {
    expect(verifySession(issueSession(SHOP, 'other_secret', NOW), SECRET, NOW)).toBeNull();
    expect(verifySession(Buffer.from(`session:${SHOP}:${NOW}:deadbeef`).toString('base64url'), SECRET, NOW)).toBeNull();
    expect(verifySession('not-base64!!', SECRET, NOW)).toBeNull();
    expect(verifySession('', SECRET, NOW)).toBeNull();
  });

  it('rejects a session dated in the future', () => {
    expect(verifySession(issueSession(SHOP, SECRET, NOW), SECRET, NOW - 5000)).toBeNull();
  });

  // Both are signed with the same secret and both travel in URLs, so an
  // install state must not be spendable as a billing credential.
  it('does not accept an OAuth state as a session, or the reverse', () => {
    expect(verifySession(issueState(SHOP, SECRET, NOW), SECRET, NOW)).toBeNull();
    expect(verifyState(issueSession(SHOP, SECRET, NOW), SHOP, SECRET, NOW)).toBe(false);
  });
});
