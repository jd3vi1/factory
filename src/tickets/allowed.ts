/** What may be done with a ticket as it stands: the same answer for every way of asking. */
import { createHash } from 'node:crypto';
import type { Context } from '../context.ts';
import { tipsOf, workBranches } from '../git/heads.ts';
import { Refused } from '../refused.ts';
import { ticketWorktrees } from '../unattended/records.ts';
import { canDesign } from './design.ts';
import { looseEnd } from './proposals.ts';
import { isClosed, missingDesigns, waitsOn } from './queue.ts';
import { asksApproval, waitingOnOwner } from './review.ts';
import { vocabulary, type Ticket } from './schema.ts';

export type Allowed = 'answer' | 'accept' | 'approve' | 'changes' | 'note' | 'move' | 'recommend' | 'edit' | 'run' | 'design' | 'split';

export type Standing = { live: boolean; pending: boolean };

/** What a person may do with a ticket as it stands. `ticket` is its newest record, `tickets` the board. */
export function allowed(ctx: Context, ticket: Ticket, tickets: Ticket[], { live, pending }: Standing): Allowed[] {
  // A run is writing the ticket: a change now would be lost or conflict with it.
  if (live) return [];
  if (isClosed(ctx, ticket)) return looseEnd(ctx, ticket, tickets) ? ['move', 'split'] : ['move'];
  const { needsHuman } = vocabulary(ctx.config).status;
  if (pending) return ['move'];
  const can: Allowed[] = ['note', 'move'];
  const waiting = ticket.status === needsHuman;
  const owner = !waiting && !ticket.draft && waitingOnOwner(ctx, ticket);
  if (waiting && !ticket.answer) can.push('answer');
  if (ticket.draft || (waiting && ticket.plan && !ticket.plan.approved)) can.push('accept');
  if (owner || (!ticket.answer && asksApproval(ctx, ticket))) can.push('approve', 'changes');
  // Once there is work on a branch, a run holds the ticket to the criteria and agent it started with.
  if (!hasBranch(ctx, ticket.id)) can.push('edit', 'recommend');
  if (!waiting && !owner && !ticket.draft && !waitsOn(ctx, ticket, tickets).length && !missingDesigns(ctx, ticket).length) can.push('run');
  if (canDesign(ctx, ticket, tickets)) can.push('design');
  return can;
}

function hasBranch(ctx: Context, id: string): boolean {
  const tips = tipsOf(ctx);
  return Object.keys(ctx.providers).some((provider) => tips.has(`${provider}/${id}`));
}

/** The agent whose branch holds the ticket's work so far: checked out in a worktree, or with commits main lacks. */
export function ownerOf(ctx: Context, ticketId: string): string | null {
  if (!hasBranch(ctx, ticketId)) return null;
  const place = ticketWorktrees(ctx).get(ticketId);
  return place ? place.branch.split('/')[0]! : workBranches(ctx, ticketId)[0]?.provider ?? null;
}

/** Changes when the ticket file does, so an edit begun on an older copy is refused rather than overwriting it. */
export const fingerprint = (ticket: Ticket) => createHash('sha256').update(JSON.stringify(ticket)).digest('hex').slice(0, 16);

/** The board an action is checked against. */
export type Board = { tickets: Ticket[]; standing: (ticketId: string) => Standing };

/** The ticket's newest record, or a refusal: a run is writing the ticket, so a change now would be lost. */
export function notRunning(board: Board, ticketId: string): Ticket {
  const current = board.tickets.find((ticket) => ticket.id === ticketId);
  if (!current) throw new Refused(`There is no ticket ${ticketId}.`, 404);
  if (board.standing(ticketId).live) throw new Refused(`${ticketId} is being run. Wait for the run to end, or stop it.`);
  return current;
}

/** The same, for one thing to do with it: a refusal unless it is allowed as the ticket stands. */
export function permitted(ctx: Context, board: Board, ticketId: string, action: Allowed): Ticket {
  const current = notRunning(board, ticketId);
  if (!allowed(ctx, current, board.tickets, board.standing(ticketId)).includes(action)) throw new Refused(`${ticketId} has changed, and this no longer applies to it.`);
  return current;
}
