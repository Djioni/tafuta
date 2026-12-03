import { AGENT_PROFILE, UCP_VERSION } from './ucp-profile';

describe('UCP agent profile', () => {
  // A capability name that does not exist is not rejected — the server just
  // withholds the tool, and search_catalog then fails as "Tool not found".
  // These names are exact; only tests keep them honest.
  it('declares the catalog capabilities under their exact names', () => {
    expect(Object.keys(AGENT_PROFILE.ucp.capabilities)).toEqual([
      'dev.ucp.shopping.catalog.search',
      'dev.ucp.shopping.catalog.lookup',
    ]);
  });

  it('declares the protocol version, without which negotiation fails outright', () => {
    expect(AGENT_PROFILE.ucp.version).toBe(UCP_VERSION);
    expect(AGENT_PROFILE.ucp.services['dev.ucp.shopping'][0].transport).toBe('mcp');
  });

  // Declaring cart or checkout would invite merchants to route work this agent
  // cannot perform.
  it('claims no capability the agent does not implement', () => {
    const names = Object.keys(AGENT_PROFILE.ucp.capabilities).join(' ');
    expect(names).not.toMatch(/cart|checkout|order|fulfillment/);
  });
});

describe('profile versioning', () => {
  // Shopify caches the profile, so a change that keeps the same URL can stay
  // invisible for as long as the cache lives.
  it('exports a version to bust that cache with', async () => {
    const { PROFILE_VERSION } = await import('./ucp-profile');
    expect(PROFILE_VERSION).toMatch(/^\d+$/);
  });
});
