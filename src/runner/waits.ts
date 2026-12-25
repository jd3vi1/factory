/** Tickets that wait for a run elsewhere because both would change the same file. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { mainRef } from '../git/branches.ts';
import { gitIn } from '../git/git.ts';
import { lockHolder } from '../lock/lock.ts';
import { locksDir, ticketLockName } from '../lock/runner.ts';
import type { Agent } from '../providers/index.ts';
import { writeStatus } from '../runner-status/status.ts';
import type { Ticket } from '../tickets/schema.ts';
import { loadTickets } from '../tickets/store.ts';
import { ticketWorktrees } from '../unattended/records.ts';

export type Clash = { id: string; path: string };

/** What a ticket's worktree changes against main so far. */
function changedIn(ctx: Context, dir: string): string[] {
  const there = gitIn(dir);
  try {
    return [there('diff', '--name-only', there('merge-base', 'HEAD', mainRef(ctx))), there('ls-files', '--others', '--exclude-standard')].flatMap((paths) => paths.split('\n'));
  } catch {
    return []; // Being made or removed just now.
  }
}

/** The first ticket of another run that starts from one of `paths` or has changed it. `own` are this run's tickets. */
export function clashElsewhere(ctx: Context, paths: string[], own: ReadonlySet<string>, startsFrom: (ticket: Ticket) => string[]): Clash | undefined {
  if (!paths.length) return undefined;
  const others = loadTickets(ctx).filter(({ id }) => !own.has(id) && lockHolder(locksDir(ctx), ticketLockName(id)));
  if (!others.length) return undefined;
  const places = ticketWorktrees(ctx);
  for (const ticket of others) {
    const dir = places.get(ticket.id)?.dir;
    const taken = new Set([...startsFrom(ticket), ...dir ? changedIn(ctx, dir) : []]);
    const path = paths.find((one) => taken.has(one));
    if (path) return { id: ticket.id, path };
  }
  return undefined;
}

const folder = (ctx: Context, id: string) => join(ctx.root, ctx.config.paths.runs, `waiting-${id}`);

/** Show the wait in `factory status` and on the board. It has a folder of its own, so the ticket's last run keeps its record. */
export function showWait(ctx: Context, id: string, agent: Agent, waits: Clash): void {
  const now = new Date().toISOString();
  writeStatus(folder(ctx, id), {
    ticket: id, provider: agent.provider.id, model: agent.model.id, pid: process.pid, startedAt: now, lastOutputAt: now,
    phase: `waiting for ${waits.id}, which works on ${waits.path} too`, waits, branch: `${agent.provider.id}/${id}`, worktree: ctx.root,
  });
}

export function endWait(ctx: Context, id: string): void {
  rmSync(folder(ctx, id), { recursive: true, force: true });
}
