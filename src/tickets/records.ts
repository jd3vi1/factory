/**
 * A run records what happened on its ticket branch, which main does not see until the merge. These read those
 * records, so `next`, `list`, the board and the queue on main agree, and write a person's answer back to them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { readAtOnce, ticketWorktrees, tipsOf, workBranches } from '../git/heads.ts';
import { PARK_SUBJECT, worktreeOf } from '../git/rebase.ts';
import { remembering } from '../git/remembering.ts';
import { isClosed } from './queue.ts';
import { vocabulary, type Ticket, type TicketData } from './schema.ts';
import { parseTicket, updateTicket } from './store.ts';

/**
 * The ticket's branch that holds work main lacks, and the ticket as its files now read there. A run that stops without a
 * question commits nothing: its worktree then holds a changed record on a branch that is still where main was.
 */
function branchRecord(ctx: Context, ticket: Ticket): { name: string; copy: Ticket; dir: string | undefined } | undefined {
  const { git } = ctx;
  const path = `${ctx.config.paths.tickets}/${ticket.file}`;
  for (const { name, tip } of workBranches(ctx, ticket.id)) {
    try {
      const dir = worktreeOf(git, name);
      const text = dir && existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : git('show', `${tip}:${path}`);
      return { name, dir, copy: parseTicket(ctx, ticket.file, text) };
    } catch {
      // Renamed or unreadable on the branch: main's copy stands.
    }
  }
  try {
    const place = ticketWorktrees(ctx).get(ticket.id);
    if (!place || place.dir === ctx.root) return undefined;
    const text = readFileSync(join(place.dir, path), 'utf8');
    // Unchanged there, it may only be older than main's.
    if (text.trim() === git('show', `${tipsOf(ctx).get(place.branch)}:${path}`).trim()) return undefined;
    return { name: place.branch, dir: place.dir, copy: parseTicket(ctx, ticket.file, text) };
  } catch {
    return undefined;
  }
}

/** A status a run or a person gave the ticket on its branch, which main's copy does not have. */
const statusFromBranch = (ctx: Context, copy: Ticket) => {
  const { status } = vocabulary(ctx.config);
  // Finished there is not finished here: it still has to be merged, and what depends on it waits for that.
  if (isClosed(ctx, copy)) return false;
  return copy.status === status.needsHuman || copy.answer !== undefined || (copy.plan?.approved && copy.status === status.ready);
};

/** One look at the records of these tickets, with their files on branches read together. */
function reading(plain: Context, tickets: Ticket[]): Context {
  const ctx = remembering(plain);
  readAtOnce(ctx, tickets.filter((ticket) => !isClosed(ctx, ticket)).flatMap((ticket) =>
    workBranches(ctx, ticket.id).map(({ tip }) => `${tip}:${ctx.config.paths.tickets}/${ticket.file}`)));
  return ctx;
}

export function withBranchRecords(plain: Context, tickets: Ticket[]): Ticket[] {
  const ctx = reading(plain, tickets);
  return tickets.map((ticket) => {
    if (isClosed(ctx, ticket)) return ticket;
    const copy = branchRecord(ctx, ticket)?.copy;
    if (!copy) return ticket;
    const { agentUsage, changes, criteria, review, question, answer, plan, notes, plain, proposes } = copy;
    return {
      ...ticket, agentUsage, changes, criteria, review, question, answer, plan, notes, ...plain && { plain }, ...proposes && { proposes },
      ...statusFromBranch(ctx, copy) && { status: copy.status },
    };
  });
}

/** Only the waiting status, for the board: it is a file on main and everything else stays main's. */
export function withHumanStatus(plain: Context, tickets: Ticket[]): Ticket[] {
  const { status } = vocabulary(plain.config);
  try {
    const ctx = reading(plain, tickets);
    return tickets.map((ticket) => {
      if (isClosed(ctx, ticket)) return ticket;
      return branchRecord(ctx, ticket)?.copy.status === status.needsHuman ? { ...ticket, status: status.needsHuman } : ticket;
    });
  } catch {
    return tickets; // No Git or no main branch yet.
  }
}

/** Replace one file in the tip commit of a branch that is not checked out, keeping it a parked commit. */
function amendBranch(ctx: Context, branch: string, path: string, text: string): void {
  const { git } = ctx;
  const ref = `refs/heads/${branch}`;
  const tip = git('rev-parse', ref);
  const scratch = mkdtempSync(join(tmpdir(), 'factory-index-'));
  try {
    const env = { ...ctx.env, GIT_INDEX_FILE: join(scratch, 'index') };
    const raw = (args: string[], input?: string) => execFileSync('git', args, { cwd: ctx.root, env, input, encoding: 'utf8' }).trim();
    raw(['read-tree', tip]);
    const blob = raw(['hash-object', '-w', '--stdin'], text);
    raw(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`]);
    const parked = git('show', '-s', '--format=%s', tip) === PARK_SUBJECT;
    const commit = raw(['commit-tree', raw(['write-tree']), '-p', parked ? git('rev-parse', `${tip}~1`) : tip, '-m', PARK_SUBJECT]);
    git('update-ref', ref, commit, tip);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Change the ticket where its record is: on its branch when a run left one, else main's checkout. */
export function writeRecord(ctx: Context, ticket: Ticket, update: (data: TicketData) => Partial<TicketData>): Ticket {
  const found = branchRecord(ctx, ticket);
  if (!found) return updateTicket(ctx, ticket.file, update);
  if (found.dir) return updateTicket({ ...ctx, root: found.dir }, ticket.file, update);
  const { file, ...data } = found.copy;
  const next = { ...data, ...update(data) };
  const text = `${JSON.stringify(next, null, 2)}\n`;
  parseTicket(ctx, file, text); // Refuses what the schema would.
  amendBranch(ctx, found.name, `${ctx.config.paths.tickets}/${file}`, text);
  return { ...next, file };
}
