import { Logger } from '@nestjs/common';
import { logEvent, truncate } from './events';

describe('logEvent', () => {
  let logger: Logger;
  let log: jest.Mock;

  beforeEach(() => {
    log = jest.fn();
    logger = { log } as unknown as Logger;
  });

  /** The line a log query has to be able to parse. */
  function emitted(): Record<string, unknown> {
    const line = log.mock.calls[0][0] as string;
    return JSON.parse(line.slice(line.indexOf('EVENT ') + 'EVENT '.length));
  }

  it('emits strict JSON after the EVENT marker', () => {
    logEvent(logger, 'search', { shop: 'acme.myshopify.com', returned: 6, empty: false });

    expect(log.mock.calls[0][0]).toMatch(/^EVENT \{/);
    expect(emitted()).toEqual({
      event: 'search',
      shop: 'acme.myshopify.com',
      returned: 6,
      empty: false,
    });
  });

  // A key present with value undefined serialises away and makes the schema
  // ragged; dropping it keeps every line's keys meaningful.
  it('drops undefined fields but keeps null and zero', () => {
    logEvent(logger, 'search', { shop: 'acme.myshopify.com', tenantId: undefined, returned: 0, approved: null });

    const e = emitted();
    expect('tenantId' in e).toBe(false);
    expect(e.returned).toBe(0);
    expect(e.approved).toBeNull();
  });

  // Observing a request must never be a way to break it.
  it('never throws, even on a value that cannot be serialised', () => {
    const circular: Record<string, unknown> = { shop: 'acme.myshopify.com' };
    circular.self = circular;

    expect(() => logEvent(logger, 'search', circular as never)).not.toThrow();
  });
});

describe('truncate', () => {
  // A shopper can paste anything into a search box.
  it('caps a long query and marks that it was cut', () => {
    const out = truncate('x'.repeat(500));
    expect(out).toHaveLength(121);
    expect(out.endsWith('…')).toBe(true);
  });

  it('leaves a normal query untouched', () => {
    expect(truncate('a beginner friendly board')).toBe('a beginner friendly board');
  });
});
