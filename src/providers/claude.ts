import { readFileSync } from 'node:fs';
import { Activity, claudeTool, resultText } from './activity.ts';
import type { Cost, LimitSnapshot, LimitWindow, Tokens } from '../usage/usage.ts';
import { windowName } from '../usage/usage.ts';
import { readClaudeUsage } from './account.ts';
import { ClaudeSpend } from './claude-usage.ts';
import { runJsonLines } from './process.ts';
import { ClaudeStats } from './stats.ts';
import { OUT_OF_USAGE, parseData, parseResult, traceEvents, type AgentResult, type Provider, type RunRequest } from './types.ts';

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
  errors?: string[];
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
    // An API error still ends as `success`, with the message as the result.
    failure: !event.is_error ? undefined : event.subtype && event.subtype !== 'success' ? event.subtype : errorText(event) || 'error',
  };
}

const errorText = (event: ClaudeResult) => [event.result, ...(event.errors ?? [])].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 300);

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

/** The environment variables behind `agents.claude` (https://code.claude.com/docs/en/env-vars); nothing when unset. */
export function claudeEnv({ promptCacheTtl, autoCompactTokens }: NonNullable<RunRequest['claudeOptions']> = {}): NodeJS.ProcessEnv {
  return {
    ...(promptCacheTtl ? { CLAUDE_CODE_PROMPT_CACHE_TTL: promptCacheTtl } : {}),
    ...(autoCompactTokens ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(autoCompactTokens) } : {}),
  };
}

/** Reads a Claude Code event stream, live or saved. */
function collect(modelId: string) {
  let commands = 0;
  let cliVersion: string | undefined;
  let sessionId: string | undefined;
  let first: LimitSnapshot | undefined;
  let last: LimitSnapshot | undefined;
  let outcome: ReturnType<typeof readClaudeResult> | undefined;
  /** Set by a `rate_limit_event` that turned a request away. */
  let rejected: { resetsAt: number | null } | undefined;
  let error = '';
  const stats = new ClaudeStats();
  const spend = new ClaudeSpend(modelId);
  return {
    observe(event: Record<string, unknown>, activity?: Activity) {
      stats.observe(event);
      spend.observe(event);
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      if (event.type === 'system' && event.subtype === 'init' && typeof event.claude_code_version === 'string') {
        cliVersion = event.claude_code_version;
      } else if (event.type === 'rate_limit_event') {
        const info = event.rate_limit_info as { status?: string; resetsAt?: unknown } | undefined;
        if (info?.status === 'rejected') rejected = { resetsAt: isCount(info.resetsAt) ? info.resetsAt : null };
        const snapshot = parseClaudeLimits(event);
        if (snapshot) { first ??= snapshot; last = snapshot; }
      } else if (event.type === 'assistant') {
        const content = (event.message as { content?: { type?: string; name?: string; id?: string; input?: Record<string, unknown>; text?: string }[] } | undefined)?.content ?? [];
        for (const block of content) {
          if (block.type === 'text' && block.text && !parseResult(block.text)) activity?.note(block.text);
          if (block.type !== 'tool_use' || block.name === 'StructuredOutput') continue;
          commands++;
          if (activity) claudeTool(activity, block.name ?? 'a tool', block.input ?? {}, block.id);
        }
      } else if (event.type === 'user') {
        const content = (event.message as { content?: unknown } | undefined)?.content;
        for (const block of Array.isArray(content) ? content as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }[] : []) {
          if (block?.type === 'tool_result' && block.tool_use_id) activity?.ended(block.tool_use_id, block.is_error === true, resultText(block.content));
        }
      } else if (event.type === 'result') {
        outcome = readClaudeResult(event as ClaudeResult);
        error = outcome.failure ? errorText(event as ClaudeResult) : '';
        if (!outcome.result && typeof event.result === 'string') activity?.note(event.result);
      }
    },
    output() {
      const counted = stats.result();
      // Turned away, or an error in the CLI's own words. A turn that still finished was not stopped by it.
      const out = !outcome?.result && (rejected || OUT_OF_USAGE.test(error));
      const full = last?.windows.filter(({ usedPercent }) => usedPercent >= 100).at(-1);
      // Older versions end the message with `|<epoch seconds>`.
      const stamp = /\|(\d{10})\b/.exec(error)?.[1];
      const limit = out ? { resetsAt: rejected?.resetsAt ?? (stamp ? Number(stamp) : full?.resetsAt ?? null), message: error || 'usage limit reached' } : undefined;
      const seen = outcome?.tokens ? undefined : spend.totals();
      return {
        failure: limit?.message ?? outcome?.failure,
        ...(limit ? { limit } : {}),
        result: outcome?.result,
        sessionId,
        data: outcome?.data,
        tokens: outcome?.tokens ?? seen?.tokens ?? null,
        cost: outcome?.cost ?? seen?.cost,
        ...(seen ? { partial: true } : {}),
        commands,
        ...(counted.calls ? { modelCalls: counted.calls, shellCommands: counted.tools?.Bash ?? 0 } : {}),
        cliVersion,
        stats: counted,
        // Claude reports meters during the turn: the first reading already includes the first request.
        limits: first ? { before: first, after: last !== first ? last : undefined } : undefined,
      };
    },
  };
}

export const claude: Provider = {
  id: 'claude',
  name: 'Claude Code',
  models: {
    opus: { id: 'claude-opus-5-6' },
    sonnet: { id: 'claude-sonnet-5-6' },
    haiku: { id: 'claude-haiku-5-5' },
    fable: { id: 'claude-fable-5-2' },
  },
  defaultModel: 'sonnet',
  defaultEffort: 'medium',
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  resumes: true,
  readUsage: ({ env }) => readClaudeUsage(env),
  fromTrace(trace, model) {
    const stream = collect(model.id);
    for (const event of traceEvents(trace)) stream.observe(event);
    return stream.output();
  },
  async run({ cwd, prompt, model, effort, schemaPath, tracePath, timeoutMs, idleMs, env, onHeartbeat, onActivity, claudeTools, claudeOptions, resume, keepSession }) {
    const lean = leanFlags(claudeTools ?? DEFAULT_TOOLS);
    const stream = collect(model.id);
    const activity = new Activity({ cwd, onActivity });
    const { launched, failure, sleptSeconds } = await runJsonLines('claude', [
      '-p', prompt, '--output-format', 'stream-json', '--verbose',
      '--model', model.id, '--effort', effort,
      '--permission-mode', 'auto', ...keepSession || resume ? [] : ['--no-session-persistence'], ...resume ? ['--resume', resume] : [],
      '--json-schema', readFileSync(schemaPath, 'utf8'), ...lean,
    ], cwd, (event) => stream.observe(event, activity), { trace: tracePath, maxMs: timeoutMs, idleMs, env: { ...(env ?? process.env), ...claudeEnv(claudeOptions) }, onHeartbeat });
    activity.finish();
    const output = stream.output();
    return { ...output, launched, sleptSeconds, failure: output.limit?.message ?? failure ?? output.failure, profile: lean.length ? 'lean' : 'full' };
  },
};
