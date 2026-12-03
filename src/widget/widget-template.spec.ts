import { Script } from 'node:vm';
import { generateWidgetJs } from './widget-template';

const CONFIG = { apiKey: 'sk_test', apiBaseUrl: 'https://api.example.com', bgColor: '#123456' };

describe('generateWidgetJs', () => {
  it('produces JavaScript that parses', () => {
    // The template is a backtick string, so an escape like '\n' meant for the
    // *generated* code turns into a literal newline inside a quoted string and
    // the whole widget fails to parse in the shopper's browser — which is what
    // happened to every embedded widget for a while, silently.
    expect(() => new Script(generateWidgetJs(CONFIG))).not.toThrow();
  });

  it('splits the NDJSON stream on a real newline escape', () => {
    expect(generateWidgetJs(CONFIG)).toContain("buffer.split('\\n')");
  });

  it('embeds the config as JSON and mounts into #smart-search', () => {
    const js = generateWidgetJs(CONFIG);
    expect(js).toContain(JSON.stringify(CONFIG));
    expect(js).toContain("getElementById('smart-search')");
    expect(js).toContain("'X-API-Key': CONFIG.apiKey");
  });
});
