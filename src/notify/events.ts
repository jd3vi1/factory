/**
 * Notices about tickets: a question, work to review, failed checks, a run that stopped or waits, a ticket that moved on. `factory ui` looks while it is
 * up, at what is on disk, so it hears of runs started anywhere, and a run itself has nothing to send.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { prepared } from '../git/prepared.ts';
import { uiState } from '../state/state.ts';
import { send, wanted, type Kind, type Notice } from './send.ts';
import { forgetStood, loadStood, saveStood, UPDATES, updatesSince } from './updates.ts';

const EVERY_MS = 20_000;
/** After a notice that could not be sent, so that a broken channel is not tried three times a minute. */
const AGAIN_MS = 5 * 60_000;
const KEPT = 1000;

export type Happening = { key: string; kind: Exclude<Kind, 'limit'>; notice: Notice; limit?: boolean; /** A run is held meanwhile. */ holding?: boolean };

const mark = (text: string) => createHash('sha256').update(text).digest('base64url').slice(0, 12);

/** What now waits for a person, each under a key that stays the same while it is the same event. No words of an agent or a person go in. */
export function happenings(state: ReturnType<typeof uiState>): Happening[] {
  return state.tickets.flatMap((ticket): Happening[] => {
    const { id, title, needs, stopped, live, lastAt } = ticket;
    const run = state.runs.find((one) => one.ticket === id);
    const tell = (kind: Happening['kind'], which: string, event: Notice['event'], heading: string, message: string): Happening =>
      ({ key: `${kind}:${id}:${which}`, kind, notice: { event, title: `${id}: ${heading}`, message: `${title}\n${message}`, ticket: id, status: ticket.status } });
    if (live && run?.limit) return [tell('waiting', String(run.limit.resetsAt), 'run-waiting', 'waits for a usage limit', 'The agent is out of usage. The run goes on by itself after the reset, or at once with another agent.')];
    if (live) return run?.question ? [{ ...tell('question', run.question.id, 'question', 'a question for you', 'The run waits for your answer. Open the board.'), holding: true }] : [];
    if (needs?.kind === 'answer') {
      return [tell('question', mark(needs.question), 'question', ticket.plan === null ? 'a question for you' : 'a plan to approve', 'It waits for you. Open the board.')];
    }
    if (needs) return [tell('review', lastAt ?? '', 'review', 'ready for your review', needs.kind === 'merge' ? 'Built, checked and waiting to be merged.' : 'Built, and waits for your approval.')];
    if (stopped) {
      if (stopped.kind === 'answered') return [];
      if (/check failed/i.test(stopped.outcome)) return [tell('checks', lastAt ?? '', 'checks-failed', 'checks failed', 'The run stopped. The work so far is kept.')];
      const limit = stopped.kind === 'limit';
      return [{ ...tell('stopped', lastAt ?? '', 'run-stopped', 'run stopped', limit ? 'The agent ran out of usage. The work so far is kept.' : 'The work so far is kept.'), limit }];
    }
    return run?.state === 'dead' ? [tell('stopped', run.startedAt, 'run-stopped', 'run stopped', 'It ended without a word. The work so far is kept.')] : [];
  });
}

const file = (ctx: Context) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), 'factory-notified-events.json');

function load(ctx: Context): string[] | undefined {
  try {
    const told = JSON.parse(readFileSync(file(ctx), 'utf8')) as unknown;
    return Array.isArray(told) ? told as string[] : undefined;
  } catch {
    return undefined;
  }
}

/** Tells what moved on since the last look. A ticket whose notice could not be sent is looked at again the next time. */
async function tellUpdates(ctx: Context, on: ReadonlySet<Kind>, state: ReturnType<typeof uiState>): Promise<boolean> {
  const before = loadStood(ctx);
  const stood = { ...before };
  let allSent = true;
  for (const { id, notices, now } of updatesSince(stood, state)) {
    let sent = true;
    for (const { kind, notice } of before ? notices : []) {
      if (!on.has(kind)) continue;
      const answer = await send(ctx, notice);
      for (const error of answer.errors) ctx.log(`Notice not sent: ${error}`);
      sent &&= answer.sent;
    }
    if (sent) stood[id] = now;
    else allSent = false;
  }
  saveStood(ctx, stood);
  return allSent;
}

/** One look. False when a notice could not be sent: it is tried again on the next one. */
export async function checkEvents(ctx: Context): Promise<boolean> {
  const on = wanted(ctx);
  const updates = UPDATES.some((kind) => on.has(kind));
  if (!updates) forgetStood(ctx);
  if (![...on].some((kind) => kind !== 'limit')) return true;
  const known = load(ctx);
  const told = new Set(known);
  let allSent = true;
  const state = uiState(await prepared(ctx));
  if (updates) allSent = await tellUpdates(ctx, on, state);
  for (const { key, kind, notice, limit, holding } of happenings(state)) {
    if (told.has(key)) continue;
    // Kinds that are off are remembered too, as is all that was there before the first look, except a question that a
    // run is waiting on: turning a kind on must not send everything old.
    const quiet = !on.has(kind) || (limit && on.has('limit')) || (!known && !holding);
    const { sent, errors } = quiet ? { sent: true, errors: [] } : await send(ctx, notice);
    for (const error of errors) ctx.log(`Notice not sent: ${error}`);
    if (sent) told.add(key);
    else allSent = false;
  }
  writeFileSync(file(ctx), JSON.stringify([...told].slice(-KEPT)));
  return allSent;
}

/** Look now and then every few seconds: a question only waits so long. Returns how to stop. */
export function watchEvents(context: () => Context): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const look = async () => {
    let wait = EVERY_MS;
    const ctx = context();
    try {
      if (!await checkEvents(ctx)) wait = AGAIN_MS;
    } catch (error) {
      ctx.log(`Tickets were not checked for notices: ${(error as Error).message}`);
    }
    if (!stopped) timer = setTimeout(() => void look(), wait).unref();
  };
  void look();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
