/** Counters for a Claude Code event stream: calls, context size, images and the tool mix. */
import type { RunStats } from './types.ts';

type Block = { type?: string; name?: string; content?: unknown };
type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
type StreamEvent = {
  type?: string;
  parent_tool_use_id?: string | null;
  message?: { id?: string; content?: Block[]; usage?: Usage };
};

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

/** Tokens a request carried in: fresh input plus everything read from or written to the cache. */
export const contextTokens = (usage: Usage | undefined) =>
  num(usage?.input_tokens) + num(usage?.cache_read_input_tokens) + num(usage?.cache_creation_input_tokens);

const hasImage = (content: unknown) => Array.isArray(content) && content.some((part) => (part as Block)?.type === 'image');

export class ClaudeStats {
  private readonly seen = new Set<string>();
  private calls = 0;
  private baseline?: number;
  private peak = 0;
  private images = 0;
  private readonly tools: Record<string, number> = {};

  /** Feed every stream event. Subagent events are skipped: they run in their own context. */
  observe(event: StreamEvent): void {
    if (event.parent_tool_use_id) return;
    if (event.type === 'assistant' && event.message) {
      const { id, usage, content = [] } = event.message;
      // One request streams as several events that repeat its id and usage; count it once.
      if (usage && id && !this.seen.has(id)) {
        this.seen.add(id);
        this.calls++;
        const context = contextTokens(usage);
        this.baseline ??= context;
        this.peak = Math.max(this.peak, context);
      }
      for (const block of content) {
        if (block.type === 'tool_use' && block.name && block.name !== 'StructuredOutput') {
          this.tools[block.name] = (this.tools[block.name] ?? 0) + 1;
        }
      }
    } else if (event.type === 'user') {
      for (const block of event.message?.content ?? []) {
        if (block.type === 'tool_result' && hasImage(block.content)) this.images++;
      }
    }
  }

  result(): RunStats {
    return {
      calls: this.calls,
      ...(this.baseline === undefined ? {} : { baselineContext: this.baseline, peakContext: this.peak }),
      ...(this.images ? { images: this.images } : {}),
      ...(Object.keys(this.tools).length ? { tools: this.tools } : {}),
    };
  }
}
