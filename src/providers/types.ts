import type { Cost, CostUnit, Limits, Tokens } from '../usage/usage.ts';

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
  onHeartbeat?: (beat: { lastOutputAt: number }) => void;
  /** Continue this earlier session instead of starting one. Only for providers that `resume`. */
  resume?: string;
  /** Keep the session on disk, because the runner may resume it. */
  keepSession?: boolean;
  /** Claude Code's built-in tools; undefined keeps the adapter's lean set. */
  claudeTools?: readonly string[];
  /** The name the Codex adapter gives Codex's app server. */
  codexClientName?: string;
};

export type RunOutput = {
  launched: boolean;
  failure?: string;
  result?: AgentResult;
  /** The CLI's id for this session, to resume it by. */
  sessionId?: string;
  /** The final message's JSON, whatever its shape: how a caller with its own schema reads the answer. */
  data?: unknown;
  tokens: Tokens | null;
  /** Cost the CLI reported itself. Left out when the runner should estimate from rates. */
  cost?: Cost;
  limits?: Limits;
  /** Shell commands or tool calls the agent made. */
  commands?: number;
  stats?: RunStats;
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
  /** Whether a session can be continued with `RunRequest.resume`. */
  resumes?: boolean;
  run(request: RunRequest): Promise<RunOutput>;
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
