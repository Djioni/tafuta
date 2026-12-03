import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { DeepSeekChatParams, THINKING_DISABLED, createDeepSeekClient } from './deepseek';

export interface GeneratedResponse {
  message: string;
  aiGenerated: boolean;
}

@Injectable()
export class ResponseService {
  private client: OpenAI;
  private model: string;
  private readonly logger = new Logger(ResponseService.name);

  constructor(private config: ConfigService) {
    ({ client: this.client, model: this.model } = createDeepSeekClient(this.config));
  }

  async generate(
    query: string,
    products: { name: string; price: number; currency: string }[],
    user?: string,
  ): Promise<string> {
    return (await this.generateDetailed(query, products, user)).message;
  }

  async generateDetailed(
    query: string,
    products: { name: string; price: number; currency: string }[],
    user?: string,
  ): Promise<GeneratedResponse> {
    if (products.length === 0) {
      return {
        message: `Sorry, I couldn't find any products matching "${query}". Try a different search term.`,
        aiGenerated: false,
      };
    }

    const productList = products
      .map((p) => `- ${p.name} (${p.price} ${p.currency})`)
      .join('\n');

    try {
      // DeepSeek intermittently returns empty content; observed on roughly one
      // call in three. One retry converts most of those into a real message
      // instead of showing the customer the generic fallback.
      for (let attempt = 1; attempt <= 2; attempt++) {
        const params: DeepSeekChatParams = {
          model: this.model,
          max_tokens: 150,
          thinking: THINKING_DISABLED,
          // Pseudonymous storefront session for provider-side usage grouping.
          ...(user ? { user } : {}),
          messages: [
            {
              role: 'system',
              // Retrieval is keyword-based, so the products below are often not
              // what the shopper asked for. Told merely to "summarise the
              // results", the model dressed snowboards up as an answer to
              // "something warm" — which reads as the assistant being broken.
              // It has to be allowed to say the store does not stock the thing.
              //
              // The widget renders the answer as text, not HTML, so any markdown
              // the model emits reaches the shopper as literal ** characters.
              content:
                `You are a shopping assistant for one store. The products below came from a ` +
                `keyword search and may have nothing to do with what the shopper asked for.\n\n` +
                `Sort them: which genuinely satisfy the request, which do not.\n` +
                `- If ANY of them fit, lead with those and name them. A mixed result is the ` +
                `normal case — retrieval casts wide — so say what fits and, in one short ` +
                `clause, that the rest do not. Asked for something to keep water cold, the ` +
                `model opened with "I could not find a match among these" while an insulated ` +
                `bottle and a vacuum flask sat in the very list it was describing. Never do ` +
                `that: a partial match is a match.\n` +
                `- Only if NONE of them fit, say you could not find a match among these and ` +
                `name in one clause what did come back. Never present an unrelated product as ` +
                `though it answered the question, and never invite the shopper to buy it ` +
                `anyway.\n` +
                `- You are seeing a handful of search results, NOT the shop's full catalogue. ` +
                `Never say what "the store" does or does not stock, and never state a price range ` +
                `for the shop. Told to speak plainly about a miss, the model claimed "all of its ` +
                `hiking gear is priced above 100 dollars" for a shop selling a 29 beanie and 34 ` +
                `dry bags — a confident falsehood about a merchant's own catalogue. Speak only ` +
                `about the products listed below.\n\n` +
                `Judge by what the product is, not by words shared with the query. Write plain ` +
                `sentences only: no markdown, no asterisks, no bold, no bullet points.`,
            },
            {
              role: 'user',
              content: `Customer searched for: "${query}"\n\nProducts found:\n${productList}`,
            },
          ],
        };
        const response = await this.client.chat.completions.create(params);

        const message = response.choices[0]?.message?.content?.trim();
        if (message) return { message, aiGenerated: true };
        this.logger.warn(`Empty response from the model (attempt ${attempt}/2)`);
      }
      return this.fallback(products, 'empty response after retry');
    } catch (err) {
      return this.fallback(products, String(err.message).split('\n')[0]);
    }
  }

  /**
   * Turns a shopper's sentence into search terms a product catalogue would
   * actually contain.
   *
   * Shopify's `search_catalog` is lexical: "a beginner friendly board" matches
   * nothing in a store whose products are all called "Snowboard", because no
   * product contains the token "beginner" and "board" is not a substring match.
   * The shopper reads that empty result as the AI failing, when in fact the AI
   * was never given anything to work with.
   *
   * Returns terms most-likely-first. Empty on failure — the caller keeps its
   * original empty result rather than breaking.
   */
  async suggestSearchTerms(
    query: string,
    max = 6,
    vocab?: { types: string[]; tags: string[] } | null,
    user?: string,
  ): Promise<string[]> {
    // Without this the model answers from what a shop of this kind generally
    // stocks, not what this one does — it suggested "hiking socks" for a shop
    // that sells none. Types and tags are the shop's own words.
    const catalogue =
      vocab && (vocab.types.length || vocab.tags.length)
        ? `\nThis shop's product types: ${vocab.types.slice(0, 25).join(', ')}.\n` +
          `Its product tags: ${vocab.tags.slice(0, 60).join(', ')}.\n` +
          `Prefer words from those two lists. Do not invent a category the shop ` +
          `does not have.\n`
        : '';

    try {
      const params: DeepSeekChatParams = {
        model: this.model,
        max_tokens: 60,
        thinking: THINKING_DISABLED,
        ...(user ? { user } : {}),
        messages: [
          {
            role: 'system',
            // The failure mode this prompt exists to stop is abstract phrasing.
            // Asked loosely, the model answered "thermal layers" and "insulated
            // jacket" for "something warm under 120" — phrases no product title
            // contains — while the store's fleece, beanie and gloves went
            // unqueried and the shopper was told nothing warm was stocked.
            // Product titles are concrete nouns, so the rewrite must be too.
            //
            // Breadth matters as much as accuracy: one description spans
            // several product types at once (warm = fleece, beanie, gloves,
            // base layer), the caller pools every term that hits, and a term
            // that matches nothing costs one cheap lexical lookup.
            content:
              `A shopper searched an online store and got no useful results. Give up to ${max} ` +
              `search terms that would appear in a product TITLE.\n` +
              `- Use concrete product nouns a catalogue prints: "fleece", "beanie", "gloves", ` +
              `"boots", "backpack", "tent". Never abstract phrases like "thermal layers", ` +
              `"winter clothing", "cold weather gear" or "starter kit" — no product is titled that.\n` +
              `- A described need usually spans several product types. Cover them: for "something ` +
              `warm" give the separate garments that are warm, not one umbrella word.\n` +
              `- One or two words per term. Ignore any price, budget or size constraint; ` +
              `that is filtered separately.\n` +
              catalogue +
              `Reply with the terms only, comma separated, no other text.`,
          },
          { role: 'user', content: query },
        ],
      };
      const response = await this.client.chat.completions.create(params);

      const raw = response.choices[0]?.message?.content?.trim() ?? '';
      const terms = raw
        .split(',')
        .map((t) => t.replace(/^[\s"'\-•\d.]+|[\s"'.]+$/g, '').toLowerCase())
        // A term as long as a sentence is the model ignoring the format and
        // would just miss again.
        .filter((t) => t.length > 1 && t.split(/\s+/).length <= 3)
        .filter((t) => t !== query.trim().toLowerCase());

      return [...new Set(terms)].slice(0, max);
    } catch (err) {
      this.logger.warn(`Could not rewrite "${query}": ${String((err as Error)?.message).split('\n')[0]}`);
      return [];
    }
  }

  // The products are already retrieved by this point — a copywriting failure
  // must not cost the customer their search results.
  private fallback(products: { name: string }[], reason: string): GeneratedResponse {
    this.logger.warn(`Response generation fell back to a static message (${reason})`);
    const count = products.length;
    return {
      message: `I found ${count} product${count === 1 ? '' : 's'} that might suit you.`,
      aiGenerated: false,
    };
  }
}
