/**
 * The board in the pieces a page asks for. A phone on a slow network first gets only what needs its owner; the rows of
 * the ticket list, one whole ticket, and everything else come when they are opened.
 */
import { createHash } from 'node:crypto';
import type { uiState } from '../state/state.ts';

export type State = ReturnType<typeof uiState>;
export type FullTicket = State['tickets'][number];

export type Group = 'needs' | 'building' | 'next' | 'later' | 'finished' | 'against';

/** Written, Building, Checks, Your review, Released. */
export function stepOf(ticket: FullTicket, done: string): 1 | 2 | 3 | 4 | 5 {
  if (ticket.live) return /gate|check/.test(ticket.live) ? 3 : 2;
  if (ticket.needs?.kind === 'merge' || ticket.needs?.kind === 'approve' || ticket.stopped?.approved) return 4;
  if (ticket.status === done) return 5;
  return ticket.attempts ? 2 : 1;
}

/** Where an open ticket is on the factory line. Each is at exactly one station; a closed one is at none. */
export type Station = 'waiting' | 'start' | 'building' | 'yours';
function stationOf(ticket: FullTicket, group: Group, asking: boolean): Station | null {
  if (asking || group === 'needs' || ticket.loose) return 'yours';
  if (group === 'finished' || group === 'against') return null;
  if (ticket.draft) return 'yours';
  if (group === 'building') return 'building';
  return group === 'next' && !ticket.waitingOn.length && !ticket.missingDesigns.length ? 'start' : 'waiting';
}

/** What a ticket at "yours" asks for, which gives its block its colour. The order is the page's. */
function blockOf({ needs, stopped, plan, loose }: FullTicket, asking: boolean) {
  if (asking) return 'ask';
  if (needs) return needs.kind === 'answer' ? (plan ? 'approve' : 'ask') : needs.kind === 'merge' ? 'merge' : 'approve';
  if (stopped) return stopped.kind === 'limit' ? 'limit' : stopped.kind === 'answered' ? 'start' : 'error';
  return loose ? 'limit' : 'draft';
}

function groupOf(state: State, ticket: FullTicket): Group {
  if (ticket.live) return 'building';
  if (ticket.needs || ticket.stopped) return 'needs';
  const at = state.statuses.findIndex(({ id }) => id === ticket.status);
  // The order `vocabulary` gives: waiting, in progress, ready, backlog, done, decided against.
  return at === 4 ? 'finished' : at === 5 ? 'against' : at === 3 || ticket.draft ? 'later' : 'next';
}

/** One line of the ticket list. Everything longer than a line is in `/api/ticket`. */
export function row(state: State, ticket: FullTicket) {
  const { id, title, type, priority, epic, status, column, live, agent, waitingOn, draft, version, can, attempts, lastOutcome, owner, recommended, criteria } = ticket;
  const run = state.runs.find((one) => one.ticket === id && one.state === 'running');
  const group = groupOf(state, ticket);
  return {
    id, title, type, priority, epic, status, column, group, station: stationOf(ticket, group, Boolean(run?.question)), step: stepOf(ticket, state.statuses[4]!.id),
    live, checking: run?.gate ? { step: run.gate.step, index: run.gate.index, of: run.gate.of } : null,
    ...run?.waits && { waitsFor: run.waits.id },
    /** Part of a run that has not come to it yet. */
    ...live && !run && { queued: true },
    ...run?.limit && { heldUntil: run.limit.resetsAt },
    agent: owner ?? recommended?.agent ?? state.defaultAgent, model: recommended?.model ?? null, lastAgent: agent,
    waitingOn, noDesign: ticket.missingDesigns.length > 0, draft, version, can, attempts, lastOutcome,
    ...ticket.plain?.title && { plain: ticket.plain.title },
    mode: ticket.mode, work: ticket.work, frees: ticket.frees.length, builds: ticket.links.find(({ kind }) => kind === 'builds')?.id ?? null, ...ticket.loose && { loose: true }, met: criteria.filter(({ checked }) => checked).length, of: criteria.length,
    needs: ticket.needs?.kind ?? null, plan: ticket.plan !== null, stopped: ticket.stopped?.kind ?? null,
  };
}
export type Row = ReturnType<typeof row>;

/** Everything about one ticket, with a line for each ticket it is linked to. */
export function whole(state: State, ticket: FullTicket) {
  const of = (id: string) => state.tickets.find((one) => one.id === id)!;
  return { ...row(state, ticket), ...ticket, links: ticket.links.map((link) => ({ ...link, row: row(state, of(link.id)) })) };
}

const DAY_MS = 86_400_000;
const FEW = 5;

/** The first screen, and what every screen needs to know about the project. */
export function today(state: State, now = Date.now()) {
  const { tickets, runs, ...about } = state;
  const rows = tickets.map((ticket) => row(state, ticket));
  const titles = new Map(tickets.map(({ id, title }) => [id, title]));
  const plain = new Map(tickets.map((ticket) => [ticket.id, ticket.plain?.title]));
  const imported = new Set(tickets.filter(({ source }) => source).map(({ id }) => id));
  const inPlain = (id: string) => (plain.get(id) ? { plain: plain.get(id)! } : {});
  const count = (group: Group) => rows.filter((one) => one.group === group).length;
  // Asked by runs that are still going, so their tickets are under "building" and nothing is asked twice.
  const questions = runs.flatMap((run) => (run.question ? [{ ...run, title: titles.get(run.ticket) ?? null, ...inPlain(run.ticket) }] : []));
  /** Whatever lets the most other work start comes first. */
  const effect = ({ frees, unmade }: FullTicket) => frees.length + unmade;
  const loose = tickets.flatMap(({ id, title, loose: end }) => (end ? [{ id, title, count: end.count }] : []));
  const line = { waiting: 0, start: 0, building: 0, yours: {} as Partial<Record<ReturnType<typeof blockOf>, number>> };
  tickets.forEach((ticket, at) => {
    const { station } = rows[at]!;
    if (station === 'yours') {
      const block = blockOf(ticket, questions.some((run) => run.ticket === ticket.id));
      line.yours[block] = (line.yours[block] ?? 0) + 1;
    } else if (station) line[station]++;
  });
  return {
    ...about,
    line,
    counts: { needs: count('needs') + questions.length, building: count('building'), next: count('next'), later: count('later'), finished: count('finished'), against: count('against') },
    epics: [...new Set(rows.filter(({ group }) => group !== 'finished' && group !== 'against').map(({ epic }) => epic))].sort((a, b) => a.localeCompare(b)),
    ...(questions.length && { questions }),
    ...(loose.length && { loose }),
    needs: tickets.flatMap((ticket, at) => rows[at]!.group === 'needs' ? [{
      ...rows[at]!, needs: ticket.needs, stopped: ticket.stopped, planText: ticket.plan, at: ticket.lastAt, review: ticket.review.length, designs: ticket.designs,
      next: ticket.next, unmade: ticket.unmade, effect: effect(ticket), cost: ticket.spend.cost, branch: ticket.owner ? `${ticket.owner}/${ticket.id}` : null,
      ...(ticket.plain && { words: ticket.plain }),
    }] : []).sort((a, b) => b.effect - a.effect),
    drafts: rows.filter(({ draft, group }) => draft && group === 'later').map(({ id, title, type, mode }) => ({ id, title, type, mode, ...inPlain(id), ...(imported.has(id) && { imported: true }) })),
    next: rows.filter(({ group }) => group === 'next').slice(0, FEW),
    runs: runs.map((run) => {
      const its = rows.find(({ id }) => id === run.ticket);
      return { ...run, title: titles.get(run.ticket) ?? null, ...its && { mode: its.mode, met: its.met, of: its.of }, ...inPlain(run.ticket) };
    }),
    recent: tickets.filter(({ lastAt, lastOutcome, status }) => lastAt && now - Date.parse(lastAt) < DAY_MS && status === state.statuses[4]!.id && lastOutcome === 'Check passed')
      .sort((a, b) => b.lastAt!.localeCompare(a.lastAt!)).slice(0, FEW).map(({ id, title, version, lastAt }) => ({ id, title, version, at: lastAt, ...inPlain(id) })),
    /** Finished work that no release holds yet: on its branch, or already on main. */
    unreleased: tickets.filter(({ needs, unreleased }) => needs?.kind === 'merge' || unreleased)
      .map(({ id, title, needs }) => ({ id, title, merged: needs?.kind !== 'merge', link: needs?.kind === 'merge' ? needs.link ?? null : null })),
  };
}

const KEEP_LISTS = 20;

/** Answers with the rows that changed since the list a page already has, or with all of them when that is not known here. */
export class Lists {
  private kept = new Map<string, Map<string, string>>();

  answer(rows: readonly Row[], have: string | null) {
    const now = new Map(rows.map((one) => [one.id, JSON.stringify(one)]));
    const mark = createHash('sha256').update([...now.values()].join('\n')).digest('base64url').slice(0, 16);
    const before = have ? this.kept.get(have) : undefined;
    this.kept.delete(mark);
    this.kept.set(mark, now);
    if (this.kept.size > KEEP_LISTS) this.kept.delete(this.kept.keys().next().value!);
    if (!before) return { mark, all: true as const, rows };
    return { mark, all: false as const, rows: rows.filter(({ id }) => before.get(id) !== now.get(id)), gone: [...before.keys()].filter((id) => !now.has(id)) };
  }
}
