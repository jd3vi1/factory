import type { Cost, CostUnit, LimitSnapshot, Limits, Tokens } from '../usage/usage.ts';

export type AgentResult = { status: 'ready' | 'blocked' | 'approve' | 'changes'; handoff: string; question?: string };

/** Per-million-token rates used to estimate cost when the CLI does not report one. */
export type Rates = {
  unit: CostUnit;
  basis: string;
  input: number;
  cachedInput: number;
  cacheWrite?: number;
  output: number;
};

export type ModelSpec = { id: string; rates?: Rates };

/** What a run did besides spend tokens: the numbers that say where its context and calls went. */
export type RunStats = {
  /** Model requests (Claude) or commands (Codex). */
  calls: number;
  /** Context size, in tokens, on the first request: what every later request re-reads before any work. */
  baselineContext?: number;
  /** The largest context any request carried. */
  peakContext?: number;
  /** Images (screenshots) the agent read; each stays in context for every later request. */
  images?: number;
  /** Tool calls by tool name. */
  tools?: Record<string, number>;
};

/** A question the agent asked while it runs; the run waits for the answer. */
export type LiveQuestion = { id: string; text: string; options: { value: string; label: string; description?: string }[]; askedAt: string };

/** Running through the project's OpenCode server (`src/live/`), so that the run can be watched, steered and answered. */
export type LiveRequest = {
  /** Git's common folder, where the server's address and password are kept. */
  gitDir: string;
  /** The project's own root, which the server is started from, whatever worktree the run is in. */
  root: string;
  port?: number;
  ticket: string;
  title: string;
  /** How long a question waits for a person before the agent is told to stop and ask on the ticket. */
  questionMs: number;
  /** The session exists and can be opened from now on. */
  onSession?: (session: string) => void;
  /** A question was asked, or with null, settled. */
  onQuestion?: (question: LiveQuestion | null) => void;
};

export type RunRequest = {
  cwd: string;
  prompt: string;
  model: ModelSpec;
  effort: string;
  /** Path to the JSON Schema the final message must match. */
  schemaPath: string;
  /** File to save the CLI's raw event stream to, for reading a run back later. */
  tracePath?: string;
  /** Stop the CLI after this long. */
  timeoutMs?: number;
  /** Stop it after this long with no output and nothing it started working. */
  idleMs?: number;
  /** The environment the CLI gets. */
  env?: NodeJS.ProcessEnv;
  onHeartbeat?: (beat: { lastOutputAt: number; sleptMs?: number }) => void;
  /** Told what the agent is doing, in a few words, as it goes. */
  onActivity?: (doing: string) => void;
  /** Continue this earlier session instead of starting one. Only for providers that `resume`. */
  resume?: string;
  /** Keep the session on disk, because the runner may resume it. */
  keepSession?: boolean;
  /** Claude Code's built-in tools; undefined keeps the adapter's lean set. */
  claudeTools?: readonly string[];
  /** `agents.claude` in the config. */
  claudeOptions?: { promptCacheTtl?: '5m' | '1h'; autoCompactTokens?: number };
  /** The name the Codex adapter gives Codex's app server. */
  codexClientName?: string;
  /** `agents.opencode`, for a run through OpenCode. */
  opencode?: { maxRetryWaitMs: number };
  /** Set when `agents.opencode.live` is on; only a provider with a `route` reads it. */
  live?: LiveRequest;
};

export type RunOutput = {
  launched: boolean;
  failure?: string;
  result?: AgentResult;
  /** The CLI's id for this session, to resume it by. */
  sessionId?: string;
  /** Time the computer slept while the CLI ran. */
  sleptSeconds?: number;
  /** The final message's JSON, whatever its shape: how a caller with its own schema reads the answer. */
  data?: unknown;
  tokens: Tokens | null;
  /** Cost the CLI reported itself. Left out when the runner should estimate from rates. */
  cost?: Cost;
  limits?: Limits;
  /** Shell commands or tool calls the agent made. */
  commands?: number;
  stats?: RunStats;
  /** Model requests and shell commands, apart, where the provider tells them apart. */
  modelCalls?: number;
  shellCommands?: number;
  cliVersion?: string;
  /** The run stopped because the account is out of usage; `resetsAt` is in epoch seconds, null when unknown. */
  limit?: { resetsAt: number | null; message: string };
  /** Tokens and cost cover only what was seen: the CLI stopped before its report. */
  partial?: boolean;
  /** How the CLI was launched when that changes what it loads, such as `lean` (trimmed tools and no skills). */
  profile?: string;
};

/** The JSON Schema of the final message every agent returns. */
export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['ready', 'blocked'] },
    handoff: { type: 'string' },
    question: { type: 'string', description: 'Empty, unless status is blocked and only a person can decide: the one question to ask them.' },
  },
  // Codex refuses a schema with optional properties; "" means no question.
  required: ['status', 'handoff', 'question'],
  additionalProperties: false,
};

/** A reviewer's answer: the handoff holds what must change. */
export const REVIEW_SCHEMA = {
  type: 'object',
  properties: { status: { type: 'string', enum: ['approve', 'changes'] }, handoff: { type: 'string' } },
  required: ['status', 'handoff'],
  additionalProperties: false,
};

/** One agent CLI the ticket runner can drive. */
export interface Provider {
  /** Short id used on the command line, in branch names (`<provider>/<ticket>`) and in usage records. */
  id: string;
  /** Display name, such as `Codex CLI`. */
  name: string;
  models: Record<string, ModelSpec>;
  defaultModel: string;
  defaultEffort: string;
  efforts: readonly string[];
  /** How it runs when not by its own CLI. A session is resumed only on the route it was started on. */
  route?: 'opencode';
  /** Whether a session can be continued with `RunRequest.resume`. */
  resumes?: boolean;
  run(request: RunRequest): Promise<RunOutput>;
  /** What a saved event stream says was spent, for a run that never reported. */
  fromTrace?(trace: string, model: ModelSpec): Partial<RunOutput>;
  /** The account's usage windows, where they can be read without a model request. */
  readLimits?(request: { cwd: string; env?: NodeJS.ProcessEnv; codexClientName?: string }): Promise<LimitSnapshot | undefined>;
  /** The same for showing to a person, where it is too slow or too loosely worded to hold runs back on. */
  readUsage?(request: { env?: NodeJS.ProcessEnv }): Promise<LimitSnapshot | undefined>;
}

/**
 * The words the CLIs use when the account is out of usage. A short server-side throttle ("rate limit", "temporarily
 * limiting requests") is not one: it passes by itself.
 */
export const OUT_OF_USAGE = /you(?:'|’)ve (?:hit|reached) your [\w' ]*limit|usage limit|out of (?:usage )?credits|credit balance is too low|spend limit|insufficient_quota|quota (?:exceeded|exhausted)|RESOURCE_EXHAUSTED/i;

/** The events of a saved stream; lines that are not JSON objects are passed over. */
export function traceEvents(trace: string): Record<string, unknown>[] {
  return trace.split('\n').flatMap((line) => {
    try {
      const event: unknown = JSON.parse(line);
      return typeof event === 'object' && event !== null ? [event as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}

/** An object, or the JSON text of one. */
export function parseData(value: unknown): unknown {
  if (typeof value !== 'string') return typeof value === 'object' && value !== null ? value : undefined;
  try {
    return parseData(JSON.parse(value));
  } catch {
    return undefined;
  }
}

export function parseResult(value: unknown): AgentResult | undefined {
  if (typeof value === 'string') {
    try {
      return parseResult(JSON.parse(value));
    } catch {
      return;
    }
  }
  const parsed = value as Partial<AgentResult> | null;
  if (parsed?.status && ['ready', 'blocked', 'approve', 'changes'].includes(parsed.status) && typeof parsed.handoff === 'string') {
    return { status: parsed.status, handoff: parsed.handoff, ...typeof parsed.question === 'string' && parsed.question.trim() && { question: parsed.question.trim() } };
  }
}

export function estimateCost(tokens: Tokens | null, rates: Rates | undefined): Cost | null {
  if (!tokens || !rates) return null;
  const written = rates.cacheWrite === undefined ? 0 : tokens.cacheWrite ?? 0;
  const fresh = tokens.input - tokens.cachedInput - written;
  const amount = (fresh * rates.input + tokens.cachedInput * rates.cachedInput +
    written * (rates.cacheWrite ?? 0) + tokens.output * rates.output) / 1_000_000;
  return { amount, unit: rates.unit, source: 'estimated', basis: rates.basis };
}
