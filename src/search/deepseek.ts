import OpenAI from 'openai';

/**
 * DeepSeek extends the OpenAI chat schema with a `thinking` switch.
 *
 * V4 models reason by default, and those reasoning tokens are drawn from the
 * same `max_tokens` budget as the answer. With a small budget the model spends
 * the whole allowance thinking and returns `finish_reason: "length"` with empty
 * content — measured at 7 empty responses out of 10 on a 200-token budget.
 * Neither intent extraction nor a two-sentence summary needs reasoning, so both
 * disable it: 10/10 succeeded and per-call latency halved.
 */
export type DeepSeekChatParams = OpenAI.ChatCompletionCreateParamsNonStreaming & {
  thinking?: { type: 'enabled' | 'disabled' };
};

export const THINKING_DISABLED = { type: 'disabled' } as const;

/** Builds a DeepSeek client from config, defaulting to the public endpoint. */
export function createDeepSeekClient(config: {
  getOrThrow: (key: string) => string;
  get: (key: string) => string | undefined;
}): { client: OpenAI; model: string } {
  return {
    // DeepSeek speaks the OpenAI wire format, so the OpenAI SDK drives it
    // unchanged once pointed at their base URL — no extra dependency needed.
    client: new OpenAI({
      apiKey: config.getOrThrow('DEEPSEEK_API_KEY'),
      baseURL: config.get('DEEPSEEK_BASE_URL') || 'https://api.deepseek.com',
    }),
    model: config.get('DEEPSEEK_MODEL') || 'deepseek-v4-flash',
  };
}
