/** Stop the run of one ticket, whoever started it: the board, another terminal or a schedule. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { lockHolder, type Owner } from '../lock/lock.ts';
import { locksDir, ticketLockName } from '../lock/runner.ts';
import { Refused } from '../refused.ts';
import { allRuns } from '../runner-status/all.ts';
import { isAlive, WAITING } from '../runner-status/status.ts';

const holderOf = (ctx: Context, id: string): Owner | undefined => lockHolder(locksDir(ctx), ticketLockName(id));

/** When a person last had the ticket's run stopped, for whoever would start it again by itself. */
const askedFile = (ctx: Context, id: string) => join(locksDir(ctx), `${ticketLockName(id)}.stopped`);

/** Whether a person had the ticket's run stopped after `since`, an instant. */
export function stopAsked(ctx: Context, id: string, since: string): boolean {
  try {
    return readFileSync(askedFile(ctx, id), 'utf8') >= since;
  } catch {
    return false;
  }
}

/** As Ctrl-C reaches it: the whole group when the run leads one, so that a check it waits for ends too. */
function interrupt(pid: number): void {
  try {
    process.kill(-pid, 'SIGINT');
  } catch {
    // It shares the group of what started it, or there are no groups here.
    process.kill(pid, 'SIGINT');
  }
}

/**
 * Tell the ticket's runner to stop, as Ctrl-C does: it stops its agent and keeps the work. Its lock says which process
 * that is and when it began, so another one that got the same number since is never touched.
 */
export function interruptRun(ctx: Context, id: string): Owner {
  const see = `See ${ctx.commands.tickets} status.`;
  const runs = allRuns(ctx).filter((run) => run.ticket === id);
  const holder = holderOf(ctx, id);
  if (!holder) {
    const waiting = runs.find((run) => run.waits && isAlive(run.pid));
    if (waiting) throw new Refused(`${id} has not started: it waits for ${waiting.waits!.id}. Stop the run that will start it with Ctrl-C where it was started.`);
    throw new Refused(`${id} is not being run. ${see}`);
  }
  if (holder.host !== hostname()) throw new Refused(`${id} is being run on another computer (${holder.host}). Stop it there.`);
  // While a parallel run sets the worktree up it holds the lock itself, and stopping it would stop its other tickets too.
  if (!runs.some((run) => !run.waits && run.pid === holder.pid)) throw new Refused(`${id} is just starting, or just ending. Try again in a moment. ${see}`);
  try {
    interrupt(holder.pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') throw new Refused(`${id} has already ended. ${see}`);
    throw new Refused(`${id} is run by another user (process ${holder.pid}), so it cannot be stopped from here.`);
  }
  mkdirSync(locksDir(ctx), { recursive: true });
  writeFileSync(askedFile(ctx, id), new Date().toISOString());
  return holder;
}

/** Whether that run has let go of the ticket within `limit` milliseconds. */
export async function hasStopped(ctx: Context, id: string, run: Owner, limit = 30_000): Promise<boolean> {
  const until = Date.now() + limit;
  while (holderOf(ctx, id)?.pid === run.pid) {
    if (Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return true;
}

/** How that run ended, from its record. It may have finished before it heard the interrupt. Undefined when no record is left. */
export function howEnded(ctx: Context, id: string, run: Owner): 'stopped' | 'finished' | 'waiting' | undefined {
  const phase = allRuns(ctx).find((one) => one.ticket === id && one.pid === run.pid)?.phase;
  return phase === undefined ? undefined : phase === 'finished' ? 'finished' : phase === WAITING ? 'waiting' : 'stopped';
}
