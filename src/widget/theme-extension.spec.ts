import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

const scriptPath = resolve(__dirname, '../../extensions/smart-search/assets/smart-search.js');
const liquidPath = resolve(__dirname, '../../extensions/smart-search/blocks/search-bar.liquid');
const appTomlPath = resolve(__dirname, '../../shopify.app.toml');

function mount(fetchImpl: (url: string, options?: any) => Promise<any>) {
  const listeners: Record<string, (...args: any[]) => void> = {};
  const element = () => ({
    hidden: false,
    disabled: false,
    textContent: '',
    value: 'boots',
    appendChild: jest.fn(),
    setAttribute: jest.fn(),
    removeAttribute: jest.fn(),
    addEventListener: jest.fn((name: string, listener: (...args: any[]) => void) => { listeners[name] = listener; }),
  });
  const form = element();
  const input = element();
  const submit = element();
  const results = element();
  const answer = element();
  const grid = element();
  const nodes: Record<string, any> = {
    '[data-smartsearch-form]': form,
    '[data-smartsearch-input]': input,
    '[data-smartsearch-submit]': submit,
    '[data-smartsearch-results]': results,
    '[data-smartsearch-answer]': answer,
    '[data-smartsearch-grid]': grid,
  };
  const root = {
    dataset: {
      api: 'https://api.example.com', shop: 'acme.myshopify.com', limit: '6', ai: 'true',
      thinkingText: 'Reading your question…', errorText: 'Search is unavailable right now.',
      aiOfflineText: 'AI answers are unavailable right now — showing matching products.',
    },
    querySelector: (selector: string) => nodes[selector],
  };

  runInNewContext(readFileSync(scriptPath, 'utf8'), {
    document: {
      readyState: 'complete',
      documentElement: { lang: 'en' },
      querySelectorAll: () => [root],
      addEventListener: jest.fn(),
      createElement: element,
    },
    window: { location: { search: '' } },
    fetch: jest.fn(fetchImpl),
    AbortController,
    Intl,
    URLSearchParams,
    TextDecoder,
    Uint8Array,
    // The debounce only spaces keystrokes out; collapsing it keeps these tests
    // synchronous without changing what gets requested.
    setTimeout: (fn: () => void) => { fn(); return 0 as any; },
    clearTimeout: () => undefined,
  });

  return { listeners, input, submit, results, answer, rootDataset: root.dataset };
}

async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i++) await new Promise((resolvePromise) => setImmediate(resolvePromise));
}

const activation = { ok: true, json: async () => ({ received: true }) };

function sessionOk(token: string) {
  return { ok: true, json: async () => ({ token, expiresAt: '2026-09-03T12:10:00.000Z' }) };
}

function searchOk() {
  return { ok: true, status: 200, body: null, json: async () => ({ products: [] }) };
}

describe('Shopify app proxy configuration', () => {
  it('declares the proxy scope and routes /apps/smart-search to the session backend', () => {
    const toml = readFileSync(appTomlPath, 'utf8');
    const scopes = toml.match(/^scopes = "(.*)"$/m)?.[1].split(',').map((s) => s.trim());
    expect(scopes).toContain('write_app_proxy');
    expect(toml).toContain('[app_proxy]');
    expect(toml).toMatch(/^url = ".*\/storefront\/proxy"$/m);
    expect(toml).toMatch(/^prefix = "apps"$/m);
    expect(toml).toMatch(/^subpath = "smart-search"$/m);
  });
});

describe('Shopify theme extension browser behavior', () => {
  it('passes translated storefront messages into an accessible live region', () => {
    const liquid = readFileSync(liquidPath, 'utf8');
    expect(liquid).toContain(`data-thinking-text="{{ 'smart_search.thinking' | t | escape }}"`);
    expect(liquid).toContain(`data-empty-text="{{ 'smart_search.empty' | t | escape }}"`);
    expect(liquid).toContain(`data-error-text="{{ 'smart_search.unavailable' | t | escape }}"`);
    expect(liquid).toContain(`data-out-text="{{ 'smart_search.out_of_stock' | t | escape }}"`);
    expect(liquid).toContain(`data-ai-offline-text="{{ 'smart_search.ai_offline' | t | escape }}"`);
    expect(liquid).toContain('data-proxy-path=');
    expect(liquid).toMatch(/data-smartsearch-answer[^>]*role="status"[^>]*aria-live="polite"/);
  });

  it('replaces the pending answer when the API returns a JSON rate-limit error', async () => {
    const ui = mount((url) => Promise.resolve(
      url.endsWith('/activated')
        ? activation
        : { ok: false, status: 429, json: async () => ({ message: 'Too many AI searches.' }) },
    ));

    ui.listeners.submit({ preventDefault: jest.fn() });
    await flush();

    expect(ui.answer.textContent).toBe('Search is unavailable right now.');
    expect(ui.answer.removeAttribute).toHaveBeenCalledWith('data-state');
    expect(ui.submit.disabled).toBe(false);
  });

  it('does not re-enable submit when an older request aborts behind a newer request', async () => {
    const ui = mount((url, options) => {
      if (url.endsWith('/activated')) return Promise.resolve(activation);
      if (url.endsWith('/session')) return Promise.resolve(sessionOk('tok-live'));
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });

    ui.listeners.submit({ preventDefault: jest.fn() });
    await flush();
    ui.input.value = 'new boots';
    ui.listeners.submit({ preventDefault: jest.fn() });
    await flush();

    expect(ui.submit.disabled).toBe(true);
  });

  describe('proxy session bootstrap', () => {
    it('bootstraps one same-origin session and attaches the bearer only to AI submissions', async () => {
      const calls: { url: string; options: any }[] = [];
      const ui = mount((url, options) => {
        calls.push({ url, options });
        if (url.endsWith('/activated')) return Promise.resolve(activation);
        if (url === '/apps/smart-search/session') return Promise.resolve(sessionOk('tok-live'));
        return Promise.resolve(searchOk());
      });
      await flush();
      expect(calls.filter((c) => c.url === '/apps/smart-search/session')).toHaveLength(1);

      ui.listeners.input();
      await flush();
      ui.listeners.submit({ preventDefault: jest.fn() });
      await flush();

      const searches = calls.filter((c) => c.url.endsWith('/storefront/search/stream'));
      expect(searches).toHaveLength(2);
      expect(JSON.parse(searches[0].options.body).ai).toBe(false);
      expect(searches[0].options.headers.Authorization).toBeUndefined();
      expect(JSON.parse(searches[1].options.body).ai).toBe(true);
      expect(searches[1].options.headers.Authorization).toBe('Bearer tok-live');

      // The token lives in memory only: never in a URL, request body, or DOM.
      expect(searches[1].url).not.toContain('tok-live');
      expect(searches[1].options.body).not.toContain('tok-live');
      expect(JSON.stringify(ui.rootDataset)).not.toContain('tok-live');
    });

    it('renews the session exactly once after a 401 and retries with the fresh token', async () => {
      let sessions = 0;
      const searchCalls: any[] = [];
      const ui = mount((url, options) => {
        if (url.endsWith('/activated')) return Promise.resolve(activation);
        if (url === '/apps/smart-search/session') { sessions += 1; return Promise.resolve(sessionOk(`tok-${sessions}`)); }
        searchCalls.push(options);
        if (options.headers.Authorization === 'Bearer tok-1') {
          return Promise.resolve({ ok: false, status: 401, json: async () => ({ message: 'expired' }) });
        }
        return Promise.resolve(searchOk());
      });
      await flush();
      ui.listeners.submit({ preventDefault: jest.fn() });
      await flush();

      expect(sessions).toBe(2);
      expect(searchCalls).toHaveLength(2);
      expect(searchCalls[1].headers.Authorization).toBe('Bearer tok-2');
      expect(ui.submit.disabled).toBe(false);
    });

    it('falls back to product-only search after a failed renewal instead of retrying forever', async () => {
      let sessions = 0;
      const searchCalls: any[] = [];
      const ui = mount((url, options) => {
        if (url.endsWith('/activated')) return Promise.resolve(activation);
        if (url === '/apps/smart-search/session') { sessions += 1; return Promise.resolve(sessionOk(`tok-${sessions}`)); }
        searchCalls.push(options);
        if (options.headers.Authorization) {
          return Promise.resolve({ ok: false, status: 401, json: async () => ({}) });
        }
        return Promise.resolve(searchOk());
      });
      await flush();
      ui.listeners.submit({ preventDefault: jest.fn() });
      await flush(12);

      expect(sessions).toBe(2);
      expect(searchCalls).toHaveLength(3);
      expect(searchCalls[2].headers.Authorization).toBeUndefined();
      expect(JSON.parse(searchCalls[2].body).ai).toBe(false);
      expect(ui.answer.textContent).toBe('AI answers are unavailable right now — showing matching products.');
    });

    it('degrades to product-only search with a clear message when bootstrap fails', async () => {
      const searchCalls: any[] = [];
      const ui = mount((url, options) => {
        if (url.endsWith('/activated')) return Promise.resolve(activation);
        if (url === '/apps/smart-search/session') return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
        searchCalls.push(options);
        return Promise.resolve(searchOk());
      });
      await flush();
      ui.listeners.submit({ preventDefault: jest.fn() });
      await flush();

      expect(searchCalls).toHaveLength(1);
      expect(JSON.parse(searchCalls[0].body).ai).toBe(false);
      expect(searchCalls[0].headers.Authorization).toBeUndefined();
      expect(ui.answer.textContent).toBe('AI answers are unavailable right now — showing matching products.');
      expect(ui.submit.disabled).toBe(false);
    });
  });
});
