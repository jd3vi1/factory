/** Before a ticket is picked, or when a person asks: commit ticket bookkeeping left on main, and bring main up to date. */
import { createContext, type Context } from '../context.ts';
import { operationInProgress, worktreeOf } from '../git/rebase.ts';
import { changedPaths, describeSync, hasRemote, isTicketEdit, syncMain, ticketCommitSubject } from '../git/branches.ts';
import { lockCheckout, Taken, withReleaseLock } from '../lock/runner.ts';
import { Refused } from '../refused.ts';
import { painter, useColor } from '../style.ts';
import { noteMain } from '../release/moves.ts';
import { writeBoard } from '../tickets/board.ts';
import { loadTickets } from '../tickets/store.ts';

/** Changed paths, untracked files listed one by one. Read raw: the Git helper trims the status columns. */
const status = (ctx: Context) => changedPaths(ctx.gitRaw('status', '--porcelain', '--untracked-files=all'));

function commitPaths(ctx: Context, changed: string[]): void {
  if (!changed.length) return;
  ctx.git('add', '--', ...changed);
  ctx.git('commit', '--quiet', '-m', ticketCommitSubject(ctx, changed));
  noteMain(ctx);
  ctx.log(painter(useColor()).ok(`Committed ticket edits on ${ctx.config.git.main}: ${changed.join(', ')}.`));
}

/**
 * Main must be clean to start, but ticket bookkeeping (a status move, a note, the board) is committed on
 * main rather than refused. Anything else stops the run with the files listed.
 */
export function commitTicketEdits(ctx: Context): void {
  const other = status(ctx).filter((path) => !isTicketEdit(ctx, path));
  if (other.length) {
    throw new Error(`Start with a clean ${ctx.config.git.main} checkout. Uncommitted changes outside the tickets:\n${other.map((path) => `  ${path}`).join('\n')}\nCommit them, then rerun.`);
  }
  loadTickets(ctx); // Refuse to commit tickets that no longer parse.
  writeBoard(ctx);
  const changed = status(ctx);
  commitPaths(ctx, changed);
}

/**
 * Ticket edits made on main while a run worked would make its merge stop. Call under the release lock. Changes to
 * anything else are a person's: nothing is committed then, and the merge says so.
 */
export function commitEditsBeforeMerge(ctx: Context): void {
  const dir = worktreeOf(ctx.git, ctx.config.git.main);
  if (!dir) return;
  const main = { ...createContext(dir, ctx.config, ctx.env), log: ctx.log };
  const tracked = changedPaths(main.gitRaw('status', '--porcelain', '--untracked-files=no'));
  if (!tracked.length || tracked.some((path) => !isTicketEdit(main, path))) return;
  loadTickets(main); // Refuse to commit tickets that no longer parse.
  writeBoard(main);
  // New tickets and a board not committed yet too: a merge would refuse to write over them.
  commitPaths(main, status(main).filter((path) => isTicketEdit(main, path)));
}

/** Bring main up to date with the remote, or stop with what a person has to do. */
export function bringMainUpToDate(ctx: Context): void {
  const sync = syncMain(ctx);
  if (sync.action === 'stop') throw new Error(sync.message);
  if (sync.action === 'fast-forward' || sync.action === 'merged') noteMain(ctx);
  const line = describeSync(ctx, sync);
  const p = painter(useColor());
  if (line) ctx.log(sync.action === 'offline' ? p.dim(line) : p.ok(line));
}

export function needRemote(ctx: Context): void {
  const { remote } = ctx.config.git;
  if (!hasRemote(ctx)) throw new Refused(`There is no Git remote called ${remote}, so there is nothing to sync with. Add it with git remote add ${remote} <url>, or name another under "git.remote" in factory.config.json.`);
}

/**
 * `factory sync`: main as it is on the remote, for a board whose tickets changed elsewhere. It pushes nothing. Runs in
 * worktrees of their own go on; one that works in main's checkout has it to itself. Returns what happened.
 */
export async function syncBoard(ctx: Context): Promise<string> {
  needRemote(ctx);
  const { main: mainBranch, remote } = ctx.config.git;
  const { tickets: t } = ctx.commands;
  const dir = worktreeOf(ctx.git, mainBranch);
  const main = dir ? { ...createContext(dir, ctx.config, ctx.env), log: ctx.log } : undefined;
  let checkout;
  try {
    checkout = main && lockCheckout(main);
  } catch (error) {
    if (!(error instanceof Taken)) throw error;
    throw new Taken(`A run is working in the checkout of ${mainBranch}, so nothing was synced. See it with ${t} status, and run ${t} sync when it has ended.`);
  }
  try {
    return await withReleaseLock(ctx, () => {
      if (main) {
        const busy = operationInProgress(main.git, main.root);
        if (busy) throw new Error(busy);
        const other = changedPaths(main.gitRaw('status', '--porcelain', '--untracked-files=no')).filter((path) => !isTicketEdit(main, path));
        if (other.length) {
          throw new Error(`Nothing was synced: ${main.root} has uncommitted changes outside the tickets.\n${other.map((path) => `  ${path}`).join('\n')}\nCommit them, then run ${t} sync again.`);
        }
        commitEditsBeforeMerge(ctx);
      }
      const sync = syncMain(ctx);
      if (sync.action === 'stop') throw new Error(sync.message);
      if (sync.action === 'offline') throw new Error(`Couldn't get ${mainBranch} from ${remote}, so nothing was synced. See why with git fetch ${remote} ${mainBranch}, then run ${t} sync again.`);
      if (sync.action === 'current') return `${mainBranch} already has everything on ${remote}.`;
      noteMain(ctx);
      return describeSync(ctx, sync)!;
    });
  } finally {
    checkout?.release();
  }
}
