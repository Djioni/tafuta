import { Logger } from '@nestjs/common';
import { resetPublicAiWindow, runWidgetSearch } from './widget-search';

describe('runWidgetSearch', () => {
  const INDEXED = [{ sku: 'LOCAL-1', name: 'Indexed Boot' }];
  const MCP = [{ sku: 'SHOP-1', name: 'Shopify Boot' }];

  const search = {
    retrieve: jest.fn().mockResolvedValue({ intent: { searchQuery: 'boots', filters: {} }, products: INDEXED, startTime: 0 }),
    envelope: jest.fn().mockReturnValue({ success: true, products: INDEXED, suggestions: [], meta: {} }),
    describe: jest.fn().mockResolvedValue('indexed message'),
    describeDetailed: jest.fn().mockResolvedValue({ message: 'indexed message', aiGenerated: true }),
  };
  const mcp = {
    search: jest.fn().mockResolvedValue({ products: MCP, meta: { source: 'shopify-mcp' } }),
    describe: jest.fn().mockResolvedValue('mcp message'),
    describeDetailed: jest.fn().mockResolvedValue({ message: 'mcp message', aiGenerated: true }),
  };

  const usage = {
    stateFor: jest.fn().mockResolvedValue({
      plan: { id: 'trial', label: 'Trial' }, period: 'trial',
      used: 0, limit: 50, remaining: 50, exhausted: false,
    }),
    reserveAiSearch: jest.fn().mockResolvedValue({
      allowed: true, reservationId: 'r1',
      state: { plan: { id: 'trial', label: 'Trial' }, period: 'trial', used: 0, limit: 50, remaining: 50, exhausted: false },
    }),
    commitAiSearch: jest.fn().mockResolvedValue(1),
    releaseAiSearch: jest.fn().mockResolvedValue(true),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    usage.stateFor.mockResolvedValue({
      plan: { id: 'trial', label: 'Trial' }, period: 'trial',
      used: 0, limit: 50, remaining: 50, exhausted: false,
    });
    usage.reserveAiSearch.mockResolvedValue({
      allowed: true, reservationId: 'r1',
      state: { plan: { id: 'trial', label: 'Trial' }, period: 'trial', used: 0, limit: 50, remaining: 50, exhausted: false },
    });
    search.describeDetailed.mockResolvedValue({ message: 'indexed message', aiGenerated: true });
    mcp.describeDetailed.mockResolvedValue({ message: 'mcp message', aiGenerated: true });
  });

  it('searches the live Shopify storefront when the tenant has a shop domain', async () => {
    const result = await runWidgetSearch(search as any, mcp as any, usage as any, { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

    expect(mcp.search).toHaveBeenCalledWith('acme.myshopify.com', 'boots', 5, { useNlu: true });
    expect(search.retrieve).not.toHaveBeenCalled();
    expect(result.products).toEqual(MCP);
    await expect(result.describe()).resolves.toBe('mcp message');
  });

  it('searches the indexed catalog when there is no shop domain', async () => {
    const result = await runWidgetSearch(search as any, mcp as any, usage as any, { id: 't1', shopDomain: null }, 'boots', 5, { ai: true });

    expect(search.retrieve).toHaveBeenCalledWith('t1', 'boots', undefined, 5, { useNlu: true });
    expect(mcp.search).not.toHaveBeenCalled();
    expect(result.products).toEqual(INDEXED);
    await expect(result.describe()).resolves.toBe('indexed message');
  });

  it('treats an absent shop domain the same as null', async () => {
    await runWidgetSearch(search as any, mcp as any, usage as any, { id: 't1' }, 'boots', 5, { ai: true });
    expect(search.retrieve).toHaveBeenCalled();
    expect(mcp.search).not.toHaveBeenCalled();
  });

  // The widget must not need to know which backend answered.
  it('returns the same envelope shape from both paths', async () => {
    const a = await runWidgetSearch(search as any, mcp as any, usage as any, { id: 't1', shopDomain: 'acme.myshopify.com' }, 'x', 5, { ai: true });
    const b = await runWidgetSearch(search as any, mcp as any, usage as any, { id: 't1' }, 'x', 5, { ai: true });
    expect(Object.keys(a.envelope).sort()).toEqual(Object.keys(b.envelope).sort());
  });

  describe('metering', () => {
    it('spends nothing on the model while the shopper is typing', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boo', 5, { ai: false });

      expect(mcp.search).toHaveBeenCalledWith('acme.myshopify.com', 'boo', 5, { useNlu: false });
      await expect(r.describe()).resolves.toBeNull();
      expect(mcp.describe).not.toHaveBeenCalled();
      expect(usage.reserveAiSearch).not.toHaveBeenCalled();
    });

    it('counts one AI search on submit', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      await r.describe();
      expect(usage.reserveAiSearch).toHaveBeenCalledWith('t1', undefined);
      expect(usage.commitAiSearch).toHaveBeenCalledWith('r1', 't1', 'trial');
      expect(usage.commitAiSearch).toHaveBeenCalledTimes(1);
    });

    // The allowance caps model calls, not the storefront.
    it('still returns products when the allowance is exhausted', async () => {
      usage.reserveAiSearch.mockResolvedValue({
        allowed: false, reservationId: null,
        state: { plan: { id: 'trial', label: 'Trial' }, period: 'trial',
          used: 49, limit: 50, remaining: 0, exhausted: true },
      });

      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      expect(r.products).toEqual(MCP);
      await expect(r.describe()).resolves.toMatch(/Choose a plan to continue/);
      expect(mcp.describe).not.toHaveBeenCalled();
      expect(usage.commitAiSearch).not.toHaveBeenCalled();
    });

    it('reports usage in the envelope so the widget can prompt an upgrade', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      expect((r.envelope as any).usage).toEqual({ plan: 'trial', used: 0, limit: 50, exhausted: false });
    });

    it('releases the reservation when response generation falls back', async () => {
      mcp.describeDetailed.mockResolvedValue({ message: 'I found 1 product that might suit you.', aiGenerated: false });
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      await expect(r.describe()).resolves.toMatch(/might suit/);
      expect(usage.releaseAiSearch).toHaveBeenCalledWith('r1');
      expect(usage.commitAiSearch).not.toHaveBeenCalled();
    });

    it('releases the reservation when retrieval throws', async () => {
      mcp.search.mockRejectedValueOnce(new Error('MCP unavailable'));
      await expect(runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true }))
        .rejects.toThrow('MCP unavailable');
      expect(usage.releaseAiSearch).toHaveBeenCalledWith('r1');
    });

    it('releases the reservation when the shopper disconnects before the answer', async () => {
      let disconnected = false;
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5,
        { ai: true, cancelled: () => disconnected });
      disconnected = true;

      await expect(r.describe()).resolves.toBeNull();
      expect(usage.releaseAiSearch).toHaveBeenCalledWith('r1');
      expect(mcp.describeDetailed).not.toHaveBeenCalled();
      expect(usage.commitAiSearch).not.toHaveBeenCalled();
    });

    it('keeps product retrieval available when usage reservation fails', async () => {
      usage.reserveAiSearch.mockRejectedValueOnce(new Error('database write unavailable'));

      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      expect(mcp.search).toHaveBeenCalledWith('acme.myshopify.com', 'boots', 5, { useNlu: false });
      expect(r.products).toEqual(MCP);
      await expect(r.describe()).resolves.toMatch(/Choose a plan to continue/);
      expect(mcp.describeDetailed).not.toHaveBeenCalled();
    });
  });

  describe('attribution', () => {
    const attribution = {
      providerUserId: 'ss_pseudonym', sessionId: 'sess-1', requestId: 'req-1',
    };

    it('threads the pseudonymous user through Shopify retrieval and description', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true, attribution });

      expect(mcp.search).toHaveBeenCalledWith(
        'acme.myshopify.com', 'boots', 5, { useNlu: true, user: 'ss_pseudonym' });
      await r.describe();
      expect(mcp.describeDetailed).toHaveBeenCalledWith('boots', MCP, 'ss_pseudonym');
    });

    it('threads the pseudonymous user through indexed retrieval and description', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1' }, 'boots', 5, { ai: true, attribution });

      expect(search.retrieve).toHaveBeenCalledWith(
        't1', 'boots', undefined, 5, { useNlu: true, user: 'ss_pseudonym' });
      await r.describe();
      expect(search.describeDetailed).toHaveBeenCalledWith('boots', INDEXED, 'ss_pseudonym');
    });

    it('stamps the search event with request and session correlation ids', async () => {
      const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      try {
        await runWidgetSearch(search as any, mcp as any, usage as any,
          { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true, attribution });

        const line = logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('EVENT '));
        expect(line).toBeDefined();
        const event = JSON.parse(line!.slice('EVENT '.length));
        expect(event).toMatchObject({ event: 'search', requestId: 'req-1', sessionId: 'sess-1' });
        expect(JSON.stringify(event)).not.toContain('ss_pseudonym');
      } finally {
        logSpy.mockRestore();
      }
    });

    it('leaves legacy unattributed callers without a provider user', async () => {
      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });

      expect(mcp.search.mock.calls[0][3]).not.toHaveProperty('user' as never);
      await r.describe();
      expect(mcp.describeDetailed).toHaveBeenCalledWith('boots', MCP, undefined);
    });
  });

  // A landing page shares its tenant's allowance pool with the store, so
  // unattributed AI answers are capped per day while attributed storefront
  // shoppers are never capped.
  describe('public AI cap', () => {
    const prev = process.env.PUBLIC_KEY_AI_PER_DAY;

    beforeEach(() => {
      resetPublicAiWindow();
    });

    afterEach(() => {
      if (prev === undefined) delete process.env.PUBLIC_KEY_AI_PER_DAY;
      else process.env.PUBLIC_KEY_AI_PER_DAY = prev;
    });

    it('caps unattributed AI answers without touching the shared pool', async () => {
      process.env.PUBLIC_KEY_AI_PER_DAY = '1';

      const first = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });
      await expect(first.describe()).resolves.toBe('mcp message');
      expect(usage.reserveAiSearch).toHaveBeenCalledTimes(1);

      const second = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true });
      // Products still search live; only the written answer is capped.
      expect(second.products).toEqual(MCP);
      await expect(second.describe()).resolves.toMatch(/demo has used its AI answers/);
      expect(usage.reserveAiSearch).toHaveBeenCalledTimes(1);
    });

    it('never caps attributed storefront shoppers', async () => {
      process.env.PUBLIC_KEY_AI_PER_DAY = '0';
      const attribution = { providerUserId: 'u', sessionId: 's', requestId: 'r' };

      const r = await runWidgetSearch(search as any, mcp as any, usage as any,
        { id: 't1', shopDomain: 'acme.myshopify.com' }, 'boots', 5, { ai: true, attribution });
      await expect(r.describe()).resolves.toBe('mcp message');
      expect(usage.reserveAiSearch).toHaveBeenCalledTimes(1);
    });
  });
});
