import { Response } from 'express';
import { SearchService } from './search.service';

/**
 * Writes a search as newline-delimited JSON: one `products` frame the moment
 * retrieval finishes, then one `message` frame once the text is generated.
 *
 * Buffering proxies would defeat this, so the response disables compression
 * and nginx-style buffering explicitly.
 */
export async function streamSearch(
  searchService: SearchService,
  res: Response,
  tenantId: string,
  query: string,
  filters?: Record<string, unknown>,
  limit?: number,
) {
  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  const write = (frame: unknown) => {
    res.write(JSON.stringify(frame) + '\n');
    // Express only flushes on its own schedule; without this the two frames
    // can arrive together and the whole exercise is pointless.
    res.flushHeaders?.();
  };

  try {
    const { intent, products, startTime } = await searchService.retrieve(
      tenantId, query, filters, limit ?? 10,
    );

    write({ type: 'products', ...searchService.envelope(products, intent, startTime, query) });

    const message = await searchService.describe(query, products);
    write({ type: 'message', message });
  } catch (err) {
    write({ type: 'error', success: false, error: 'Search failed' });
  } finally {
    res.end();
  }
}
