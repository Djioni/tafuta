/**
 * The UCP agent profile Shopify fetches to identify this agent.
 *
 * Storefront MCP needs no API key, but `search_catalog` refuses to run unless
 * `meta.ucp-agent.profile` points at a publicly reachable JSON document — a
 * failed fetch returns `profile_unreachable`, not an auth error. So the profile
 * is served by this service rather than hosted separately.
 *
 * Only the catalog capability is declared. Cart and checkout are deliberately
 * absent until the agent actually performs those actions: capabilities are
 * negotiated per request, and declaring ones we do not implement invites
 * merchants to route work we cannot handle.
 */
export const UCP_VERSION = '2026-04-08';

/**
 * Bump whenever AGENT_PROFILE changes.
 *
 * Shopify fetches and caches the profile, so a correction is invisible until
 * its cache expires — a wrong capability name stayed live for an hour and
 * surfaced only as "Tool not found: search_catalog", which points at the tool
 * rather than the stale profile behind it. Sending the version as a query
 * parameter makes a changed profile a different URL, so it is refetched at once.
 */
export const PROFILE_VERSION = '2';

export const AGENT_PROFILE = {
  ucp: {
    version: UCP_VERSION,
    services: {
      'dev.ucp.shopping': [
        {
          version: UCP_VERSION,
          spec: 'https://ucp.dev/2026-04-08/specification/overview',
          transport: 'mcp',
          schema: 'https://ucp.dev/2026-04-08/services/shopping/mcp.openrpc.json',
        },
      ],
    },
    capabilities: {
      // The capability names are exact and are negotiated per request. A name
      // that does not exist is not an error: the server simply does not expose
      // the tool, and the call then fails as "Tool not found: search_catalog",
      // which points at the tool rather than at the profile that caused it.
      'dev.ucp.shopping.catalog.search': [{
        version: UCP_VERSION,
        spec: 'https://ucp.dev/2026-04-08/specification/catalog/search',
        schema: 'https://ucp.dev/2026-04-08/schemas/shopping/catalog_search.json',
      }],
      'dev.ucp.shopping.catalog.lookup': [{
        version: UCP_VERSION,
        spec: 'https://ucp.dev/2026-04-08/specification/catalog/lookup',
        schema: 'https://ucp.dev/2026-04-08/schemas/shopping/catalog_lookup.json',
      }],
    },
  },
} as const;
