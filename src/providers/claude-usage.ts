/**
 * What a Claude Code run had spent when it was stopped before reporting it: token counts from the stream's
 * messages, priced at API list prices (https://platform.claude.com/docs/en/about-claude/pricing). Output counts in
 * the stream are taken early in each reply, so both are low.
 */
import type { Cost, Tokens } from '../usage/usage.ts';

/** US dollars per million tokens: fresh input, cache read, 5-minute write, 1-hour write, output. */
type Price = [input: number, read: number, write: number, write1h: number, output: number];

const PRICES: [RegExp, Price, Price?][] = [
  [/fable-5-2/, [8, 0.2, 10, 16, 40]],
  [/opus-5-[56]/, [4, 0.2, 5, 8, 20]],
  [/sonnet-5-[56]/, [2, 0.1, 2.5, 4, 10]],
  // Haiku costs more on a prompt over 100,000 tokens.
  [/haiku-5-5/, [0.1, 0.01, 0.125, 0.2, 0.5], [0.5, 0.05, 0.625, 1, 2.5]],
];

type Usage = {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number } | null;
  output_tokens?: number;
};
type Event = { type?: string; message?: { id?: string; model?: string; usage?: Usage } };

const num = (value: unknown) => (Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0);

export class ClaudeSpend {
  /** One request streams as several events that repeat its id; the last one's usage stands. */
  private readonly requests = new Map<string, { model: string; usage: Usage }>();

  private readonly model: string;

  constructor(model: string) { this.model = model; }

  observe(event: Event): void {
    const { id, model = this.model, usage } = (event.type === 'assistant' ? event.message : undefined) ?? {};
    if (id && usage) this.requests.set(id, { model, usage });
  }

  totals(): { tokens: Tokens; cost?: Cost } | undefined {
    if (!this.requests.size) return undefined;
    const tokens = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
    let amount = 0;
    let priced = true;
    for (const { model, usage } of this.requests.values()) {
      const fresh = num(usage.input_tokens);
      const read = num(usage.cache_read_input_tokens);
      const written = num(usage.cache_creation_input_tokens);
      const output = num(usage.output_tokens);
      tokens.input += fresh + read + written;
      tokens.cachedInput += read;
      tokens.cacheWrite += written;
      tokens.output += output;
      const entry = PRICES.find(([pattern]) => pattern.test(model));
      if (!entry) { priced = false; continue; }
      const [input, cached, write, write1h, out] = (fresh + read + written > 100_000 && entry[2]) || entry[1];
      const long = Math.min(num(usage.cache_creation?.ephemeral_1h_input_tokens), written);
      amount += (fresh * input + read * cached + (written - long) * write + long * write1h + output * out) / 1_000_000;
    }
    return { tokens, ...(priced ? { cost: { amount, unit: 'usd', source: 'estimated', basis: 'API list prices, on the tokens seen before it stopped' } } : {}) };
  }
}
