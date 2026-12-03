import { normaliseAdminDomain, normaliseStorefrontDomain } from './shop-domain';

describe('normaliseAdminDomain', () => {
  it('accepts a bare shop name, a full domain or a URL', () => {
    expect(normaliseAdminDomain('acme')).toBe('acme.myshopify.com');
    expect(normaliseAdminDomain('acme.myshopify.com')).toBe('acme.myshopify.com');
    expect(normaliseAdminDomain('https://acme.myshopify.com/admin')).toBe('acme.myshopify.com');
    expect(normaliseAdminDomain('  ACME.myshopify.com  ')).toBe('acme.myshopify.com');
  });

  // The domain arrives in a request body; without the allowlist the service
  // would POST an access token to any host a caller names.
  it.each([
    '169.254.169.254',            // cloud metadata
    '127.0.0.1',
    'internal-admin.corp',
    'evil.com',
    'acme.myshopify.com.evil.com',
    'acme.myshopify.com:8080@evil.com',
  ])('rejects %s', (host) => {
    expect(() => normaliseAdminDomain(host)).toThrow(/only available on \*\.myshopify\.com/);
  });

  it('rejects empty input', () => {
    expect(() => normaliseAdminDomain('')).toThrow(/required/);
  });

  // A bare name is a shop handle, so it is suffixed rather than rejected —
  // "localhost" becomes a myshopify subdomain and cannot reach the loopback.
  it('suffixes a bare name so it cannot resolve locally', () => {
    expect(normaliseAdminDomain('localhost')).toBe('localhost.myshopify.com');
  });
});

describe('normaliseStorefrontDomain', () => {
  // Merchants serve the storefront from custom domains, so an allowlist is
  // impossible — but these are never real storefronts.
  it('accepts custom domains and myshopify domains', () => {
    expect(normaliseStorefrontDomain('allbirds.com')).toBe('allbirds.com');
    expect(normaliseStorefrontDomain('https://www.allbirds.com/products/x')).toBe('www.allbirds.com');
    expect(normaliseStorefrontDomain('acme')).toBe('acme.myshopify.com');
  });

  it.each([
    '169.254.169.254',
    '127.0.0.1',
    '10.0.0.5',
    'db.internal',
    'host.local',
    '::1',
  ])('rejects %s', (host) => {
    expect(() => normaliseStorefrontDomain(host)).toThrow(/not a valid storefront domain/);
  });

  it('suffixes a bare name rather than resolving it locally', () => {
    expect(normaliseStorefrontDomain('localhost')).toBe('localhost.myshopify.com');
    expect(normaliseStorefrontDomain('localhost:3001')).toBe('localhost.myshopify.com');
  });

  it('strips an embedded credential so it cannot smuggle a host', () => {
    expect(normaliseStorefrontDomain('https://user:pass@allbirds.com/x')).toBe('allbirds.com');
  });
});
