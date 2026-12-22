/** Before a ticket is picked: commit ticket bookkeeping left on main, and bring main up to date. */
import type { Context } from '../context.ts';
import { changedPaths, describeSync, isTicketEdit, syncMain, ticketCommitSubject } from '../git/branches.ts';
import { painter, useColor } from '../style.ts';
import { noteMain } from '../release/moves.ts';
import { writeBoard } from '../tickets/board.ts';
import { loadTickets } from '../tickets/store.ts';

/** Changed paths, untracked files listed one by one. Read raw: the Git helper trims the status columns. */
const status = (ctx: Context) => changedPaths(ctx.gitRaw('status', '--porcelain', '--untracked-files=all'));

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
  if (!changed.length) return;
  ctx.git('add', '--', ...changed);
  ctx.git('commit', '--quiet', '-m', ticketCommitSubject(ctx, changed));
  noteMain(ctx);
  ctx.log(painter(useColor()).ok(`Committed ticket edits on ${ctx.config.git.main}: ${changed.join(', ')}.`));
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
