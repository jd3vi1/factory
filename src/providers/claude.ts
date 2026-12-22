import { readFileSync } from 'node:fs';
import type { Cost, LimitSnapshot, LimitWindow, Tokens } from '../usage/usage.ts';
import { windowName } from '../usage/usage.ts';
import { runJsonLines } from './process.ts';
import { ClaudeStats } from './stats.ts';
import { parseData, parseResult, type AgentResult, type Provider } from './types.ts';

const windowMinutes: Record<string, number> = { five_hour: 300, seven_day: 10080 };

type ClaudeUsage = {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
};

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** Claude reports fresh input apart from cache reads and writes; fold them into one inclusive input total. */
export function readClaudeTokens(value: unknown): Tokens | null {
  if (typeof value !== 'object' || value === null) return null;
  const usage = value as ClaudeUsage;
  const { input_tokens: fresh, cache_read_input_tokens: read = 0, cache_creation_input_tokens: written = 0, output_tokens: output } = usage;
  if (![fresh, read, written, output].every(isCount)) return null;
  const thinking = usage.output_tokens_details?.thinking_tokens;
  return {
    input: fresh! + read + written,
    cachedInput: read,
    ...(written ? { cacheWrite: written } : {}),
    output: output!,
    ...(isCount(thinking) && thinking > 0 && thinking <= output! ? { reasoning: thinking } : {}),
  };
}

/** A `rate_limit_event` carries every unified window; utilization is a 0–1 fraction. */
export function parseClaudeLimits(event: unknown, capturedAt = new Date().toISOString()): LimitSnapshot | undefined {
  const info = (event as { rate_limit_info?: { unifiedWindows?: Record<string, unknown> } } | null)?.rate_limit_info;
  const windows: LimitWindow[] = Object.entries(info?.unifiedWindows ?? {}).flatMap(([key, value]) => {
    const { utilization, resetsAt } = (value ?? {}) as { utilization?: unknown; resetsAt?: unknown };
    if (typeof utilization !== 'number' || utilization < 0) return [];
    const minutes = windowMinutes[key] ?? null;
    return [{
      name: windowName(minutes, key),
      minutes,
      usedPercent: Math.round(utilization * 10_000) / 100,
      resetsAt: isCount(resetsAt) ? resetsAt : null,
    }];
  }).sort((a, b) => (a.minutes ?? Infinity) - (b.minutes ?? Infinity));
  if (windows.length) return { capturedAt, windows };
}

type ClaudeResult = {
  type: 'result';
  is_error?: boolean;
  subtype?: string;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  usage?: unknown;
  modelUsage?: Record<string, { costBasis?: string }>;
};

export function readClaudeResult(event: ClaudeResult): { result?: AgentResult; data?: unknown; tokens: Tokens | null; cost?: Cost; failure?: string } {
  const bases = [...new Set(Object.values(event.modelUsage ?? {}).map(({ costBasis }) => costBasis).filter(Boolean))];
  const cost: Cost | undefined = typeof event.total_cost_usd === 'number' && event.total_cost_usd >= 0
    ? { amount: event.total_cost_usd, unit: 'usd', source: 'reported', basis: `Claude Code${bases.length ? ` (${bases.join(', ')} price)` : ''}` }
    : undefined;
  return {
    result: parseResult(event.structured_output) ?? parseResult(event.result),
    data: parseData(event.structured_output) ?? parseData(event.result),
    tokens: readClaudeTokens(event.usage),
    cost,
    failure: event.is_error ? event.subtype ?? 'error' : undefined,
  };
}

/**
 * Flags that keep a ticket run's context small. Without them every run started at 24-38K tokens (all
 * built-in tools, every skill, each MCP server) that every later request re-read; with them, about 10K.
 * An empty `tools` list leaves the CLI at its defaults.
 */
/** What the agent needs: a shell, and files to read and change. The result tool is always added. */
export const DEFAULT_TOOLS = ['Bash', 'Read', 'Edit', 'Write'];

export function leanFlags(tools: readonly string[]): string[] {
  if (!tools.length) return [];
  return ['--tools', tools.join(','), '--disable-slash-commands', '--strict-mcp-config', '--exclude-dynamic-system-prompt-sections'];
}

export const claude: Provider = {
  id: 'claude',
  name: 'Claude Code',
  models: {
    opus: { id: 'claude-opus-5-5' },
    sonnet: { id: 'claude-sonnet-5-5' },
    haiku: { id: 'claude-haiku-5-5' },
    fable: { id: 'claude-fable-5-2' },
  },
  defaultModel: 'sonnet',
  defaultEffort: 'medium',
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  resumes: true,
  async run({ cwd, prompt, model, effort, schemaPath, tracePath, timeoutMs, idleMs, env, onHeartbeat, claudeTools, resume, keepSession }) {
    let commands = 0;
    let sessionId: string | undefined;
    const stats = new ClaudeStats();
    const lean = leanFlags(claudeTools ?? DEFAULT_TOOLS);
    let first: LimitSnapshot | undefined;
    let last: LimitSnapshot | undefined;
    let outcome: ReturnType<typeof readClaudeResult> | undefined;
    const { launched, failure } = await runJsonLines('claude', [
      '-p', prompt, '--output-format', 'stream-json', '--verbose',
      '--model', model.id, '--effort', effort,
      '--permission-mode', 'auto', ...keepSession || resume ? [] : ['--no-session-persistence'], ...resume ? ['--resume', resume] : [],
      '--json-schema', readFileSync(schemaPath, 'utf8'), ...lean,
    ], cwd, (event) => {
      stats.observe(event);
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      if (event.type === 'rate_limit_event') {
        const snapshot = parseClaudeLimits(event);
        if (snapshot) { first ??= snapshot; last = snapshot; }
      } else if (event.type === 'assistant') {
        const content = (event.message as { content?: { type?: string; name?: string }[] } | undefined)?.content ?? [];
        for (const block of content) if (block.type === 'tool_use' && block.name !== 'StructuredOutput') {
          commands++;
          console.log(`Claude is using ${block.name ?? 'a tool'}…`);
        }
      } else if (event.type === 'result') {
        outcome = readClaudeResult(event as ClaudeResult);
        if (!outcome.result && typeof event.result === 'string') console.log(event.result);
      }
    }, { trace: tracePath, maxMs: timeoutMs, idleMs, env, onHeartbeat });
    return {
      launched,
      failure: failure ?? outcome?.failure,
      result: outcome?.result,
      sessionId,
      data: outcome?.data,
      tokens: outcome?.tokens ?? null,
      cost: outcome?.cost,
      commands,
      stats: stats.result(),
      profile: lean.length ? 'lean' : 'full',
      // Claude reports meters during the turn: the first reading already includes the first request.
      limits: first ? { before: first, after: last !== first ? last : undefined } : undefined,
    };
  },
};
