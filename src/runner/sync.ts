/** Before a ticket is picked: commit ticket bookkeeping left on main, and bring main up to date. */
import { createContext, type Context } from '../context.ts';
import { worktreeOf } from '../git/rebase.ts';
import { changedPaths, describeSync, isTicketEdit, syncMain, ticketCommitSubject } from '../git/branches.ts';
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
