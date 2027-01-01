/**
 * Notices about a ticket moving on: created, started, finished or moved. They are found by comparing the tickets with
 * how they stood at the last look, so that nothing that happened before notices were turned on is told.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import type { uiState } from '../state/state.ts';
import type { Kind, Notice } from './send.ts';

export const UPDATES = ['created', 'started', 'finished', 'moved'] as const satisfies readonly Kind[];

/** How a ticket stood: its status, and when its last seen run began. */
export type Stood = { status: string; run?: string };
export type Update = { id: string; notices: { kind: Kind; notice: Notice }[]; now: Stood };

/** What changed for each ticket since `before`. A ticket that stands as it did is left out. */
export function updatesSince(before: Readonly<Record<string, Stood>>, state: ReturnType<typeof uiState>): Update[] {
  const [, inProgress, , , done] = state.statuses.map(({ id }) => id);
  const asks = state.statuses.find((one) => one.asks)?.id;
  return state.tickets.flatMap((ticket): Update[] => {
    const { id, title, version } = ticket;
    const was = before[id];
    const run = state.runs.find((one) => one.ticket === id && one.state === 'running' && !one.waits);
    // The record of a run that is going, or of work that waits to be merged, is ahead of where the ticket stands.
    const ahead = ticket.live !== null || ticket.needs?.kind === 'merge';
    const status = ahead && was ? was.status : ticket.status;
    const started = run?.startedAt ?? was?.run;
    const now: Stood = { status, ...started && { run: started } };
    if (was && was.status === now.status && was.run === now.run) return [];
    const notices: Update['notices'] = [];
    const tell = (kind: Kind, event: Notice['event'], heading: string, message: string) =>
      notices.push({ kind, notice: { event, title: `${id}: ${heading}`, message: message ? `${title}\n${message}` : title, ticket: id, status } });
    const label = state.statuses.find((one) => one.id === status)?.label ?? status;
    if (!was) tell('created', 'ticket-created', 'new ticket', '');
    if (run && run.startedAt !== was?.run) tell('started', 'ticket-started', 'started', `${state.agents.find((one) => one.id === run.provider)?.name ?? run.provider} is working on it.`);
    if (was && was.status !== status) {
      if (status === done) tell('finished', 'ticket-finished', 'finished', version ? `Released in ${version}.` : '');
      // Work that begins, or stops and asks, has notices of its own.
      else if (status !== inProgress && status !== asks) tell('moved', 'ticket-moved', `moved to ${label}`, '');
    }
    return [{ id, notices, now }];
  });
}

const file = (ctx: Context) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), 'factory-notified-tickets.json');

/** How the tickets stood at the last look; undefined before the first. */
export function loadStood(ctx: Context): Record<string, Stood> | undefined {
  try {
    const found = JSON.parse(readFileSync(file(ctx), 'utf8')) as unknown;
    return found && typeof found === 'object' && !Array.isArray(found) ? found as Record<string, Stood> : undefined;
  } catch {
    return undefined;
  }
}

export const saveStood = (ctx: Context, stood: Record<string, Stood>) => writeFileSync(file(ctx), JSON.stringify(stood));

/** With these notices off, what was seen is forgotten: turning them on later starts from then. */
export const forgetStood = (ctx: Context) => rmSync(file(ctx), { force: true });
