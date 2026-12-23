/** Provider-neutral agent usage records, totals and the text helpers the ticket views share. */
import { z } from 'zod';

const text = z.string().min(1);
const count = z.number().int().nonnegative();

/** Token counts. `input` includes cached reads and cache writes; `reasoning` is part of `output`. */
export const tokensSchema = z.strictObject({
  input: count,
  cachedInput: count,
  cacheWrite: count.optional(),
  output: count,
  reasoning: count.optional(),
});
export type Tokens = z.infer<typeof tokensSchema>;

export const COST_UNITS = ['credits', 'usd'] as const;
export type CostUnit = (typeof COST_UNITS)[number];

/** A cost the provider reported, or one estimated from the model's per-million rates. */
export const costSchema = z.strictObject({
  amount: z.number().nonnegative(),
  unit: z.enum(COST_UNITS),
  source: z.enum(['reported', 'estimated']),
  basis: text,
});
export type Cost = z.infer<typeof costSchema>;

/** One rate-limit window as a percentage of the account's allowance. */
const windowSchema = z.strictObject({
  name: text,
  minutes: count.nullable(),
  usedPercent: z.number().nonnegative(),
  resetsAt: count.nullable(),
});
export type LimitWindow = z.infer<typeof windowSchema>;
export const snapshotSchema = z.strictObject({
  capturedAt: z.iso.datetime(),
  windows: z.array(windowSchema).min(1),
});
export type LimitSnapshot = z.infer<typeof snapshotSchema>;
export const limitsSchema = z.strictObject({
  before: snapshotSchema.optional(),
  after: snapshotSchema.optional(),
});
export type Limits = z.infer<typeof limitsSchema>;

/** Where a run's calls and context went; see `RunStats`. */
export const statsSchema = z.strictObject({
  calls: count,
  baselineContext: count.optional(),
  peakContext: count.optional(),
  images: count.optional(),
  tools: z.record(text, count).optional(),
});
export type Stats = z.infer<typeof statsSchema>;

/** Why an attempt ended. */
export const STOP_REASONS = [
  'passed', 'quick-check', 'gate', 'review', 'incomplete', 'blocked', 'needs-human', 'usage-limit', 'timeout', 'stalled',
  'launch-failed', 'cli-error', 'interrupted',
] as const;
export type StopReason = (typeof STOP_REASONS)[number];

// Everything added after the first release is optional: a missing field means unknown, never zero.
export const attemptSchema = z.strictObject({
  startedAt: z.iso.datetime(),
  provider: text,
  agent: text,
  model: text,
  effort: text,
  /** Left out for the agent's own CLI. */
  route: z.enum(['opencode']).optional(),
  outcome: text,
  /** A station's run that is not the builder's: its cost is counted apart. */
  role: z.enum(['draft', 'review', 'plan']).optional(),
  /** What a review asked to change, one point each. */
  reviewNotes: z.array(text).optional(),
  /** A print of the diff an approving review read. */
  diff: text.optional(),
  stopReason: z.enum(STOP_REASONS).optional(),
  /** Awake seconds the agent ran; time slept, agent and checks together, is apart. */
  seconds: count,
  sleptSeconds: count.optional(),
  gateSeconds: count.optional(),
  gateSteps: z.array(z.strictObject({ name: text, seconds: count })).optional(),
  /** The one-minute load average when the checks started. */
  load: z.number().nonnegative().optional(),
  /** What failed in the gate: the step, or the failing tests. */
  gateFailure: text.optional(),
  /** Tests that timed out in the full gate and passed when rerun alone. */
  flakyTests: z.array(text).optional(),
  promptBytes: count,
  /** How many acceptance criteria the ticket had. */
  criteria: count.optional(),
  /** Tokens and cost cover only what was seen before the run was stopped. */
  partial: z.boolean().optional(),
  /** The runner that wrote a `Running` record. */
  pid: count.optional(),
  modelCalls: count.optional(),
  shellCommands: count.optional(),
  cliVersion: text.optional(),
  /** Shell commands or tool calls the agent made. */
  commands: count.optional(),
  /** The CLI's saved event stream, relative to the repository. */
  trace: text.optional(),
  /** The CLI's session id, so a retry can continue it. */
  session: text.optional(),
  /** How the agent CLI was launched when that changes what it loads (`lean` or `full`). */
  profile: text.optional(),
  stats: statsSchema.optional(),
  tokens: tokensSchema.nullable(),
  cost: costSchema.nullable(),
  limits: limitsSchema.optional(),
});
export type AgentAttempt = z.infer<typeof attemptSchema>;

/** The builder's own runs: what passed or blocked a ticket, without reviews and plans. */
export const builderRuns = (attempts: readonly AgentAttempt[] = []) => attempts.filter(({ role }) => !role);

/** Well-known window lengths get short names, so Codex and Claude readings line up. */
export function windowName(minutes: number | null, fallback: string): string {
  if (minutes === 300) return '5h';
  if (minutes === 10080) return 'weekly';
  return fallback.replace(/_/g, ' ');
}

// --- Totals ---------------------------------------------------------------

export type CostTotals = Partial<Record<CostUnit, { amount: number; estimated: boolean }>>;

export function summarizeAgentUsage(attempts: readonly AgentAttempt[]) {
  const tokens = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  const costs: CostTotals = {};
  let reported = 0;
  let costed = 0;
  let seconds = 0;
  let gateSeconds = 0;
  for (const attempt of attempts) {
    seconds += attempt.seconds;
    gateSeconds += attempt.gateSeconds ?? 0;
    if (attempt.tokens) {
      tokens.input += attempt.tokens.input;
      tokens.cachedInput += attempt.tokens.cachedInput;
      tokens.cacheWrite += attempt.tokens.cacheWrite ?? 0;
      tokens.output += attempt.tokens.output;
      tokens.reasoning += attempt.tokens.reasoning ?? 0;
      reported++;
    }
    if (attempt.cost) {
      const total = costs[attempt.cost.unit] ??= { amount: 0, estimated: false };
      total.amount += attempt.cost.amount;
      total.estimated ||= attempt.cost.source === 'estimated';
      costed++;
    }
  }
  const passed = attempts.filter(({ outcome }) => outcome === 'Check passed').length;
  return { runs: attempts.length, passed, tokens, reported, costs, costed, seconds, gateSeconds, ...summarizeStats(attempts) };
}
/** `gate 3 · usage-limit 2 · 1 not recorded · slept 2h 10m`, or '' when no run recorded either. */
export function formatStops(attempts: readonly AgentAttempt[]): string {
  const counts = new Map<string, number>();
  for (const { stopReason } of attempts) if (stopReason && stopReason !== 'passed') counts.set(stopReason, (counts.get(stopReason) ?? 0) + 1);
  const unknown = attempts.filter(({ stopReason }) => !stopReason).length;
  const slept = attempts.reduce((total, { sleptSeconds }) => total + (sleptSeconds ?? 0), 0);
  if (!counts.size && !slept) return '';
  return [
    ...[...counts].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason} ${count}`),
    unknown ? `${unknown} not recorded` : '',
    slept ? `slept ${formatSeconds(slept)}` : '',
  ].filter(Boolean).join(' · ');
}

/** Calls, context and images over the runs that recorded them (older runs did not). */
export function summarizeStats(attempts: readonly AgentAttempt[]) {
  const measured = attempts.flatMap(({ stats }) => (stats ? [stats] : []));
  const sized = measured.filter(({ baselineContext }) => baselineContext !== undefined);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const calls = sum(measured.map((stats) => stats.calls));
  return {
    measured: measured.length,
    calls,
    images: sum(measured.map((stats) => stats.images ?? 0)),
    /** Mean context on a run's first request: the cost every later request re-reads. */
    baselineContext: sized.length ? Math.round(sum(sized.map((stats) => stats.baselineContext!)) / sized.length) : undefined,
    peakContext: sized.length ? Math.max(...sized.map((stats) => stats.peakContext ?? 0)) : undefined,
    /** Mean calls a run: long runs re-read a growing context, so this tracks cost more than ticket count does. */
    callsPerRun: measured.length ? Math.round(calls / measured.length) : undefined,
  };
}

/** `34 calls · context 10.5K at start, 48K at peak · 3 images` */
export function formatStats(summary: ReturnType<typeof summarizeStats>): string {
  if (!summary.measured) return 'not recorded';
  return [
    `${summary.calls} calls`,
    summary.baselineContext === undefined ? '' : `context ${formatCount(summary.baselineContext)} at start, ${formatCount(summary.peakContext ?? 0)} at peak`,
    summary.images ? `${summary.images} ${summary.images === 1 ? 'image' : 'images'}` : '',
  ].filter(Boolean).join(' · ');
}

export type UsageSummary = ReturnType<typeof summarizeAgentUsage>;

/** `provider model (effort)` labels, one per distinct configuration, in first-seen order. */
export const agentLabel = ({ provider, model, effort, role }: AgentAttempt) => `${provider} ${model} (${effort})${role ? ` ${role}` : ''}`;
export const agentLabels = (attempts: readonly AgentAttempt[]) => [...new Set(attempts.map(agentLabel))];

// --- Formatting -------------------------------------------------------------

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
const exact = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export const formatCount = (value: number, precise = false) => (precise ? exact : compact).format(value);

export function formatSeconds(total: number): string {
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours ? `${hours}h ${minutes}m` : `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function formatCost(amount: number, unit: CostUnit, estimated: boolean, precise = false): string {
  const digits = precise ? 3 : amount >= 100 ? 0 : unit === 'usd' ? 2 : 1;
  const minimum = 10 ** -digits;
  const sign = unit === 'usd' ? '$' : '';
  const value = amount > 0 && amount < minimum ? '<' + sign + minimum.toFixed(digits) : sign + amount.toFixed(digits);
  return (estimated ? '≈' : '') + value + (unit === 'credits' ? ' credits' : '');
}

export function formatCosts(costs: CostTotals, precise = false): string {
  return COST_UNITS.flatMap((unit) => {
    const total = costs[unit];
    return total ? [formatCost(total.amount, unit, total.estimated, precise)] : [];
  }).join(' + ');
}

/** `6.59M in (97% cached) · 21.5K out (5.64K reasoning)` */
export function formatTokens(tokens: Tokens, precise = false): string {
  const n = (value: number) => formatCount(value, precise);
  const share = tokens.input ? Math.round((tokens.cachedInput / tokens.input) * 100) : 0;
  const cached = precise ? `${n(tokens.cachedInput)} cached` : `${share}% cached`;
  const written = tokens.cacheWrite ? `, ${n(tokens.cacheWrite)} cache writes` : '';
  const reasoning = tokens.reasoning ? ` (${n(tokens.reasoning)} reasoning)` : '';
  return `${n(tokens.input)} in (${cached}${written}) · ${n(tokens.output)} out${reasoning}`;
}

// Readings a few minutes apart can report slightly different reset times for the same window.
const RESET_TOLERANCE_SECONDS = 300;

/** `5h 0% → 3% (+3 pp) · weekly 63% → 64%`: a change shows only when both readings share a window. */
export function formatLimits({ before, after }: Limits): string {
  const names = [...new Set([...(before?.windows ?? []), ...(after?.windows ?? [])].map(({ name }) => name))];
  return names.map((name) => {
    const start = before?.windows.find((window) => window.name === name);
    const end = after?.windows.find((window) => window.name === name);
    const reading = (window?: LimitWindow) => window ? percent.format(window.usedPercent) + '%' : '—';
    const comparable = start && end && after &&
      start.resetsAt !== null && end.resetsAt !== null &&
      Math.abs(start.resetsAt - end.resetsAt) <= RESET_TOLERANCE_SECONDS &&
      Date.parse(after.capturedAt) < start.resetsAt * 1_000 && end.usedPercent >= start.usedPercent;
    const change = comparable ? ` (+${percent.format(end.usedPercent - start.usedPercent)} pp)` : '';
    return `${name} ${reading(start)} → ${reading(end)}${change}`;
  }).join(' · ');
}

/** `2026-12-06 05:24 UTC` */
export const formatStarted = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
