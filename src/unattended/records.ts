/**
 * A run that stops leaves its record uncommitted in its worktree, where main never sees it. Read the newest
 * copy of each open ticket: the checked-out ticket branch's file, in whichever worktree has it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { ticketWorktrees } from '../git/heads.ts';
import { remembering } from '../git/remembering.ts';
import { withBranchRecords } from '../runner/select.ts';
import { isClosed } from '../tickets/queue.ts';
import type { Ticket } from '../tickets/schema.ts';
import { loadTickets, parseTicket } from '../tickets/store.ts';

export { ticketWorktrees };

export function latestTickets(plain: Context): Ticket[] {
  const ctx = remembering(plain);
  const places = ticketWorktrees(ctx);
  return withBranchRecords(ctx, loadTickets(ctx)).map((ticket) => {
    const place = places.get(ticket.id);
    if (!place || isClosed(ctx, ticket)) return ticket;
    try {
      const copy = parseTicket(ctx, ticket.file, readFileSync(join(place.dir, ctx.config.paths.tickets, ticket.file), 'utf8'));
      return { ...ticket, status: copy.status, version: copy.version, agentUsage: copy.agentUsage, changes: copy.changes, criteria: copy.criteria, review: copy.review, notes: copy.notes, question: copy.question, answer: copy.answer, plan: copy.plan, ...copy.plain && { plain: copy.plain } };
    } catch {
      return ticket;
    }
  });
}
