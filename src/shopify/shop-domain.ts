import { BadRequestException } from '@nestjs/common';

// Hosts that must never be reachable from a caller-supplied domain: cloud
// metadata endpoints, loopback, and private ranges.
const BLOCKED_HOST = /^(localhost|.*\.local|.*\.internal|\[?::1\]?|0\.0\.0\.0)$/i;
const IP_LITERAL = /^\d{1,3}(\.\d{1,3}){3}$|^\[?[0-9a-f:]+\]?$/i;

/** Strips scheme, path, port and credentials from caller-supplied input. */
function bareHost(input: string): string {
  const stripped = String(input ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/^[^@/]*@/, '')   // user:pass@ would otherwise smuggle a host
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')      // an explicit port is never valid for Shopify
    .toLowerCase();

  if (!stripped) throw new BadRequestException('A Shopify shop domain is required');
  return stripped;
}

/**
 * Admin API domain. Shopify only ever serves the Admin API from
 * *.myshopify.com, so anything else is rejected outright — the shop domain
 * arrives in a request body, and without this the service would issue
 * authenticated POSTs to any host a caller names.
 */
export function normaliseAdminDomain(input: string): string {
  const host = bareHost(input);
  const full = host.includes('.') ? host : `${host}.myshopify.com`;

  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(full)) {
    throw new BadRequestException(
      `Shopify Admin API is only available on *.myshopify.com, got "${full}"`,
    );
  }
  return full;
}

/**
 * Storefront MCP domain. Merchants serve this from their own custom domains
 * (allbirds.com works), so an allowlist is not possible — but IP literals and
 * internal names are never a real storefront and are refused.
 */
export function normaliseStorefrontDomain(input: string): string {
  const host = bareHost(input);
  const full = host.includes('.') ? host : `${host}.myshopify.com`;

  if (BLOCKED_HOST.test(full) || IP_LITERAL.test(full)) {
    throw new BadRequestException(`"${full}" is not a valid storefront domain`);
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(full)) {
    throw new BadRequestException(`"${full}" is not a valid storefront domain`);
  }
  return full;
}
