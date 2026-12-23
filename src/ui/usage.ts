/** What the cost screen shows: the recorded runs of the board, in totals. Costs in different units are never added. */
import { attemptRecords } from '../usage/records.ts';
import { suggest, type AttemptRecord } from '../usage/suggest.ts';
import { summarizeAgentUsage, type AgentAttempt, type CostUnit } from '../usage/usage.ts';
import { latestTickets } from '../unattended/records.ts';
import type { Host } from './host.ts';

const DEAREST = 5;
/** Past this, weeks are too many to read. */
const WEEKS_UP_TO_DAYS = 70;

function sums(attempts: readonly AgentAttempt[]) {
  const { runs, seconds, costs, costed } = summarizeAgentUsage(attempts);
  return { runs, seconds, costs, unpriced: runs - costed };
}

function grouped<T>(items: readonly T[], key: (item: T) => string): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...groups.get(key(item)) ?? [], item]);
  return [...groups];
}

/** The Monday of the week, or the month. UTC, as the records are. */
function periodOf(iso: string, by: 'week' | 'month'): string {
  const day = new Date(iso);
  if (by === 'month') return day.toISOString().slice(0, 7);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** By the setup that took a ticket first: how many tickets, and how many of those passed at once. */
function firstTries(records: readonly AttemptRecord[]) {
  const found = new Map<string, { tickets: number; passed: number }>();
  for (const [, attempts] of grouped(records, ({ ticket }) => ticket)) {
    const first = attempts.toSorted((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''))[0]!;
    const at = `${first.agent}\0${first.model}`;
    const count = found.get(at) ?? { tickets: 0, passed: 0 };
    found.set(at, { tickets: count.tickets + 1, passed: count.passed + Number(first.passed) });
  }
  return found;
}

export function usage({ ctx }: Host) {
  const tickets = latestTickets(ctx).filter((ticket) => ticket.agentUsage?.length);
  const attempts = tickets.flatMap((ticket) => ticket.agentUsage!);
  const records = attemptRecords(tickets);
  const starts = attempts.map(({ startedAt }) => startedAt).sort();
  const days = starts.length ? (Date.parse(starts.at(-1)!) - Date.parse(starts[0]!)) / 86_400_000 : 0;
  const by = days > WEEKS_UP_TO_DAYS ? 'month' as const : 'week' as const;
  const first = firstTries(records);
  const rows = tickets.map((ticket) => ({ id: ticket.id, title: ticket.title, ...sums(ticket.agentUsage!) }));
  const dearest = (unit: CostUnit) => rows.filter(({ costs }) => costs[unit]).sort((a, b) => b.costs[unit]!.amount - a.costs[unit]!.amount).slice(0, DEAREST);
  const { changes, rules } = suggest(records);
  return {
    ...sums(attempts),
    since: starts[0] ?? null,
    by,
    periods: grouped(attempts, ({ startedAt }) => periodOf(startedAt, by)).sort(([a], [b]) => b.localeCompare(a)).map(([start, runs]) => ({ start, ...sums(runs) })),
    agents: grouped(attempts, ({ provider, model }) => `${provider}\0${model}`).map(([at, runs]) => ({
      agent: runs[0]!.provider, model: runs[0]!.model, ...sums(runs), first: first.get(at) ?? { tickets: 0, passed: 0 },
    })).sort((a, b) => b.runs - a.runs),
    dearest: { usd: dearest('usd'), credits: dearest('credits') },
    changes,
    rules,
  };
}
