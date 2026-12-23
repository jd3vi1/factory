/**
 * What recorded runs suggest changing: which agent to recommend for a kind of work, and which mistakes
 * repeat often enough to be worth a prompt rule. It only proposes; nothing here writes files.
 */
import { formatSpec } from '../providers/index.ts';

export type AgentConfig = { agent: string; model: string; effort: string };

export type AttemptRecord = AgentConfig & {
  ticket: string;
  epic?: string;
  type?: string;
  /** ISO time; orders a ticket's attempts. Without it they are taken in the order given. */
  startedAt?: string;
  /** The gate passed. */
  passed: boolean;
  seconds: number;
  cost?: { amount: number; unit: string } | null;
  /** The failing step, or `file > test; file > test`. */
  gateFailure?: string;
  reviewNotes?: readonly string[];
};

export type SuggestOptions = {
  /** What a work type is. Default `epic`; a record without it falls back to the other. */
  by?: 'epic' | 'type';
  /** The recommendation in force per work type. Without one, the most used setup is the baseline. */
  current?: Readonly<Record<string, AgentConfig>>;
  /** Tickets a setup needs before it can be compared. Default 5. */
  minSample?: number;
  /** Rise in first-pass rate that counts as better. Default 0.25, two tickets in a sample of 5. */
  minRateGain?: number;
  /** Share of cost or time saved that counts as better at no worse a pass rate. Default 0.25. */
  minSaving?: number;
  /** Tickets a failure or note must appear in. Default 3. */
  minTickets?: number;
};

export type ConfigStats = AgentConfig & {
  /** Tickets this setup took first. Everything below is per ticket. */
  sample: number;
  firstPassRate: number;
  /** Mean attempts after the first. */
  retries: number;
  /** Median, over the `sample` tickets with every attempt priced in one unit. Absent when units are mixed. */
  cost?: { amount: number; unit: string; sample: number };
  seconds: number;
};

export type Change = { workType: string; from: ConfigStats; to: ConfigStats; why: string };
export type Rule = { kind: 'gate' | 'review'; text: string; tickets: string[] };
export type Suggestions = { workTypes: { workType: string; configs: ConfigStats[] }[]; changes: Change[]; rules: Rule[]; minSample: number };

const label = (config: AgentConfig) => formatSpec(config);
const same = (a: AgentConfig, b: AgentConfig) => a.agent === b.agent && a.model === b.model && a.effort === b.effort;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = key(item);
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  return groups;
}

/** One ticket's cost, only when every attempt has one in the same unit. */
function ticketCost(attempts: AttemptRecord[]) {
  const unit = attempts[0]!.cost?.unit;
  if (!unit || attempts.some(({ cost }) => cost?.unit !== unit)) return undefined;
  return { unit, amount: attempts.reduce((total, { cost }) => total + cost!.amount, 0) };
}

function statsFor(tickets: AttemptRecord[][]): ConfigStats {
  const { agent, model, effort } = tickets[0]![0]!;
  const costs = tickets.flatMap((attempts) => ticketCost(attempts) ?? []);
  const oneUnit = costs.length > 0 && costs.every(({ unit }) => unit === costs[0]!.unit);
  return {
    agent, model, effort,
    sample: tickets.length,
    firstPassRate: tickets.filter((attempts) => attempts[0]!.passed).length / tickets.length,
    retries: tickets.reduce((total, attempts) => total + attempts.length - 1, 0) / tickets.length,
    cost: oneUnit ? { amount: median(costs.map(({ amount }) => amount)), unit: costs[0]!.unit, sample: costs.length } : undefined,
    seconds: median(tickets.map((attempts) => attempts.reduce((total, { seconds }) => total + seconds, 0))),
  };
}

const percent = (rate: number) => `${Math.round(rate * 100)}%`;

/** Why `candidate` beats `base`, or undefined when the difference is not real. */
function reasonToSwitch(candidate: ConfigStats, base: ConfigStats, { minSample, minRateGain, minSaving }: Required<Pick<SuggestOptions, 'minSample' | 'minRateGain' | 'minSaving'>>) {
  const rates = `first-pass ${percent(candidate.firstPassRate)} (${candidate.sample} tickets) against ${percent(base.firstPassRate)} (${base.sample})`;
  const comparable = candidate.cost && base.cost && candidate.cost.unit === base.cost.unit && candidate.cost.sample >= minSample && base.cost.sample >= minSample;
  const costNote = comparable ? `median cost ${candidate.cost!.amount} against ${base.cost!.amount} ${base.cost!.unit}` : 'costs not comparable';
  // Rounding keeps 0.8 - 0.55 from falling short of 0.25.
  const gain = Math.round((candidate.firstPassRate - base.firstPassRate) * 1e6) / 1e6;
  if (gain >= minRateGain) return `${rates}; ${costNote}`;
  if (gain < 0) return undefined;
  if (comparable && candidate.cost!.amount <= base.cost!.amount * (1 - minSaving)) return `${rates}; ${costNote}`;
  const dearer = comparable && candidate.cost!.amount > base.cost!.amount;
  if (!dearer && candidate.seconds <= base.seconds * (1 - minSaving)) return `${rates}; median time ${candidate.seconds}s against ${base.seconds}s; ${costNote}`;
  return undefined;
}

const normalizedNote = (note: string) => note.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function repeated(attempts: readonly AttemptRecord[], kind: Rule['kind'], minTickets: number): Rule[] {
  const found = attempts.flatMap((attempt) => {
    const texts = kind === 'gate' ? (attempt.gateFailure?.split(/;\s+(?=\S[^;]* > )/) ?? []) : [...(attempt.reviewNotes ?? [])];
    return texts.map((text) => text.replace(/\s+/g, ' ').trim()).filter(Boolean)
      .map((text) => ({ text, key: kind === 'gate' ? text : normalizedNote(text), ticket: attempt.ticket }));
  });
  return [...groupBy(found.filter(({ key }) => key), ({ key }) => key).values()].flatMap((group) => {
    const tickets = [...new Set(group.map(({ ticket }) => ticket))];
    if (tickets.length < minTickets) return [];
    const { text } = group[0]!;
    return [{ kind, tickets, text: kind === 'gate' ? `Before finishing, check that this passes: ${text}` : `Reviews keep asking: ${text}` }];
  });
}

export function suggest(attempts: readonly AttemptRecord[], options: SuggestOptions = {}): Suggestions {
  const { by = 'epic', current = {}, minSample = 5, minRateGain = 0.25, minSaving = 0.25, minTickets = 3 } = options;
  const thresholds = { minSample, minRateGain, minSaving };
  const tickets = [...groupBy(attempts, ({ ticket }) => ticket).values()]
    .map((group) => [...group].sort((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? '')));
  const workType = ([first]: AttemptRecord[]) => (by === 'epic' ? first!.epic ?? first!.type : first!.type ?? first!.epic) ?? 'other';

  const workTypes: Suggestions['workTypes'] = [];
  const changes: Change[] = [];
  for (const [name, group] of [...groupBy(tickets, workType)].sort(([a], [b]) => a.localeCompare(b))) {
    const configs = [...groupBy(group, (ticket) => label(ticket[0]!)).values()].map(statsFor).sort((a, b) => b.sample - a.sample);
    workTypes.push({ workType: name, configs });
    const inForce = Object.hasOwn(current, name) ? current[name] : undefined;
    const base = inForce ? configs.find((config) => same(config, inForce)) : configs[0];
    if (!base || base.sample < minSample) continue;
    const [best] = configs
      .filter((config) => config !== base && config.sample >= minSample)
      .flatMap((config) => {
        const why = reasonToSwitch(config, base, thresholds);
        return why ? [{ config, why }] : [];
      })
      .sort((a, b) => b.config.firstPassRate - a.config.firstPassRate || a.config.seconds - b.config.seconds);
    if (best) changes.push({ workType: name, from: base, to: best.config, why: best.why });
  }
  const rules = [...repeated(attempts, 'gate', minTickets), ...repeated(attempts, 'review', minTickets)].sort((a, b) => b.tickets.length - a.tickets.length);
  return { workTypes, changes, rules, minSample };
}

export function renderSuggestions({ workTypes, changes, rules, minSample }: Suggestions): string {
  if (!workTypes.length) return 'No recorded runs to learn from yet.';
  const row = (config: ConfigStats) => [
    `  ${label(config)}: ${config.sample} ${config.sample === 1 ? 'ticket' : 'tickets'}`,
    `first-pass ${percent(config.firstPassRate)}`,
    `${config.retries.toFixed(1)} retries`,
    config.cost ? `median ${Number(config.cost.amount.toFixed(3))} ${config.cost.unit}` : 'cost not comparable',
    `median ${Math.round(config.seconds)}s`,
    config.sample < minSample ? 'too few to compare' : '',
  ].filter(Boolean).join(' · ');
  return [
    'Runs by work type',
    ...workTypes.map(({ workType, configs }) => [workType, ...configs.map(row)].join('\n')),
    '',
    'Proposed recommendation changes',
    ...(changes.length ? changes.map(({ workType, from, to, why }) => `  ${workType}: ${label(from)} → ${label(to)} (${why})`) : ['  None: no difference is large enough on enough tickets.']),
    '',
    'Proposed prompt rules',
    ...(rules.length ? rules.map(({ text, tickets }) => `  ${text} [${tickets.join(', ')}]`) : ['  None: nothing repeats often enough.']),
  ].join('\n');
}
