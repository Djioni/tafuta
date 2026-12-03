import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { DeepSeekChatParams, THINKING_DISABLED, createDeepSeekClient } from './deepseek';

export interface NluResult {
  searchQuery: string;
  filters: Record<string, unknown>;
}

// DeepSeek's JSON mode requires the word "json" and a worked example in the
// prompt, otherwise it is prone to returning prose or empty content.
const SYSTEM_PROMPT = `You are a search query analyzer for an e-commerce product search engine.
Analyze the user query and reply with json in exactly this shape:

{"searchQuery": "core product search terms", "filters": {"minPrice": 0, "maxPrice": 150, "inStock": true}}

Rules:
- searchQuery: the core product search terms, keeping descriptive words like colour, style and material.
- filters: include minPrice, maxPrice or inStock ONLY when the user explicitly mentions a price range or a stock requirement. Omit any filter the user did not ask for; an empty object is correct when they asked for none.
- Do NOT include category or brand filters — the vector search handles relevance.

Example query: "warm waterproof jacket for hiking under 150 euros"
Example json: {"searchQuery": "warm waterproof hiking jacket", "filters": {"maxPrice": 150}}`;

@Injectable()
export class NluService {
  private client: OpenAI;
  private model: string;
  private readonly logger = new Logger(NluService.name);

  constructor(private config: ConfigService) {
    ({ client: this.client, model: this.model } = createDeepSeekClient(this.config));
  }

  private params(query: string, user?: string): DeepSeekChatParams {
    return {
      model: this.model,
      response_format: { type: 'json_object' },
      // Bounded so a runaway generation cannot truncate the JSON mid-string.
      max_tokens: 200,
      thinking: THINKING_DISABLED,
      // The pseudonymous storefront session; groups provider usage per shopper
      // session without identifying anyone. Omitted for trusted callers.
      ...(user ? { user } : {}),
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: query },
      ],
    };
  }

  async extractIntent(query: string, user?: string): Promise<NluResult> {
    try {
      const response = await this.client.chat.completions.create(this.params(query, user));

      let content = response.choices[0]?.message?.content?.trim();
      if (!content) {
        // DeepSeek documents that JSON mode occasionally returns empty content.
        this.logger.warn('Empty response from the model, retrying once');
        const retry = await this.client.chat.completions.create(this.params(query, user));
        content = retry.choices[0]?.message?.content?.trim();
      }
      if (!content) return this.fallback(query, 'empty response after retry');

      const parsed = JSON.parse(content);
      if (typeof parsed.searchQuery !== 'string' || !parsed.searchQuery.trim()) {
        return this.fallback(query, 'response had no usable searchQuery');
      }

      return {
        searchQuery: parsed.searchQuery,
        filters: typeof parsed.filters === 'object' && parsed.filters !== null ? parsed.filters : {},
      };
    } catch (err) {
      return this.fallback(query, String(err.message).split('\n')[0]);
    }
  }

  // Intent extraction only adds price/stock filters on top of the raw query, so
  // degrading to the raw query keeps search working rather than failing it.
  private fallback(query: string, reason: string): NluResult {
    this.logger.warn(`Intent extraction fell back to the raw query (${reason})`);
    return { searchQuery: query, filters: {} };
  }
}
