/** What an unattended run did, as JSON and Markdown in its session folder. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { sessionsDir } from '../budget/session.ts';
import { formatCost, formatSeconds, type CostUnit } from '../usage/usage.ts';

export type Outcome = 'released' | 'waiting-release' | 'waiting-merge' | 'needs-person' | 'failed' | 'skipped' | 'out-of-usage';

export type SummaryTicket = {
  id: string;
  title: string;
  outcome: Outcome;
  /** Recorded this run, one entry a unit; units are never added together. */
  costs: Partial<Record<CostUnit, { amount: number; estimated: boolean }>>;
  seconds: number;
  version?: string;
  /** The branch, worktree or trace to look at. */
  where?: string;
  /** What a person has to answer or do. */
  question?: string;
  /** Agent attempts this run made. */
  attempts: number;
  /** The first of them passed the gate. */
  firstPass?: boolean;
  /** Released with no owner change and no earlier stopped run. */
  untouched?: boolean;
  /** Seconds from its first recorded attempt to its release. */
  releaseSeconds?: number;
};

export type Summary = {
  startedAt: string;
  finishedAt: string;
  exitCode: number;
  /** Why the run ended before the queue did. */
  stopped?: string;
  tickets: SummaryTicket[];
  checks: { name: string; ok: boolean; log: string; ticket?: string }[];
  /** Shares from 0 to 1, or null with nothing to take a share of. */
  firstPassRate: number | null;
  untouchedRate: number | null;
  medianReleaseSeconds: number | null;
};

const share = (part: number, whole: number) => (whole ? part / whole : null);

export function totals(tickets: SummaryTicket[]): Pick<Summary, 'firstPassRate' | 'untouchedRate' | 'medianReleaseSeconds'> {
  const tried = tickets.filter((t) => t.attempts > 0);
  const released = tickets.filter((t) => t.outcome === 'released' && t.attempts > 0);
  const times = released.flatMap((t) => t.releaseSeconds ?? []).sort((a, b) => a - b);
  const middle = Math.floor(times.length / 2);
  return {
    firstPassRate: share(tried.filter((t) => t.firstPass).length, tried.length),
    untouchedRate: share(released.filter((t) => t.untouched).length, released.length),
    medianReleaseSeconds: times.length ? (times.length % 2 ? times[middle]! : Math.round((times[middle - 1]! + times[middle]!) / 2)) : null,
  };
}

const costText = (costs: SummaryTicket['costs']) =>
  (Object.entries(costs) as [CostUnit, { amount: number; estimated: boolean }][])
    .map(([unit, { amount, estimated }]) => formatCost(amount, unit, estimated)).join(' + ') || 'no cost';

const WORDS: Partial<Record<Outcome, string>> = {
  'waiting-release': 'merged, waiting for release',
  'waiting-merge': 'on a branch or PR, waiting to be merged',
};

const percent = (value: number | null) => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);

export function renderSummary(summary: Summary): string {
  const count = (outcome: Outcome) => summary.tickets.filter((t) => t.outcome === outcome).length;
  const line = (t: SummaryTicket) => `- ${t.id} ${t.title}: ${WORDS[t.outcome] ?? t.outcome}${t.version ? ` ${t.version}` : ''} · ${costText(t.costs)} · ${formatSeconds(t.seconds)}${t.where ? ` · ${t.where}` : ''}`;
  const waiting = summary.tickets.filter((t) => t.question);
  return [
    `# Run of ${summary.startedAt.slice(0, 16).replace('T', ' ')} UTC`,
    `${count('released')} released, ${count('waiting-release') ? `${count('waiting-release')} merged and waiting for release, ` : ''}${count('waiting-merge')} waiting for a merge, ${count('needs-person')} waiting for a person, ${count('failed')} failed, ${count('skipped')} skipped${count('out-of-usage') ? `, ${count('out-of-usage')} left for a usage limit` : ''}. Exit ${summary.exitCode}.`,
    summary.stopped ? `Stopped early: ${summary.stopped}` : '',
    `First-pass rate ${percent(summary.firstPassRate)} · released without human edits ${percent(summary.untouchedRate)} · median ticket-to-release ${summary.medianReleaseSeconds === null ? 'n/a' : formatSeconds(summary.medianReleaseSeconds)}`,
    summary.tickets.length ? `## Tickets\n\n${summary.tickets.map(line).join('\n')}` : 'No tickets to run.',
    waiting.length ? `## Waiting for a person\n\n${waiting.map((t) => `- ${t.id}: ${t.question}`).join('\n')}` : '',
    summary.checks.length ? `## Checks on main\n\n${summary.checks.map((c) => `- ${c.name}: ${c.ok ? 'passed' : `failed, ${c.ticket ?? 'no ticket'}, log ${c.log}`}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n') + '\n';
}

export function writeSummary(dir: string, summary: Summary): void {
  writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(join(dir, 'summary.md'), renderSummary(summary));
}

/** The newest session that wrote one. Session names start with their time. */
export function latestSummary(ctx: Context): Summary {
  const root = sessionsDir(ctx);
  let names: string[] = [];
  try {
    names = readdirSync(root).sort().reverse();
  } catch {
    // No run yet.
  }
  for (const name of names) {
    try {
      return JSON.parse(readFileSync(join(root, name, 'summary.json'), 'utf8')) as Summary;
    } catch {
      // A run that is still going, or a plain --budget session.
    }
  }
  throw new Error(`No unattended run has written a summary yet. Run one with ${ctx.commands.run} --unattended.`);
}
