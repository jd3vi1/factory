/** Which ticket is next, and why one is passed over. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { draftMessage } from './accept.ts';
import { builderRuns } from '../usage/usage.ts';
import { waitingOnOwner } from './review.ts';
import { vocabulary, type Ticket } from './schema.ts';

export const isClosed = (ctx: Context, ticket: Ticket) => {
  const { status } = vocabulary(ctx.config);
  return ticket.status === status.done || ticket.status === status.wontfix;
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Design folders an open criterion says a /design canvas is exported to, that the project lacks. Runner agents
 * launch without skills, so they cannot make the canvas and would stop blocked. Empty without `designs` config.
 */
export function missingDesigns(ctx: Context, ticket: Ticket): string[] {
  const folder = ctx.config.designs?.folder;
  if (!folder) return [];
  const named = new RegExp(`${escape(folder)}/([\\w.-]+)/`, 'g');
  const folders = new Set<string>();
  for (const { checked, text } of ticket.criteria) {
    if (checked || !/(?:^|[\s(])\/design\b/.test(text)) continue;
    for (const [, name] of text.matchAll(named)) folders.add(`${folder}/${name}/`);
  }
  return [...folders].filter((path) => !existsSync(join(ctx.root, path)));
}

/** The tickets this one depends on that are not closed yet. An id missing from the board counts as open. */
export function waitsOn(ctx: Context, ticket: Ticket, tickets: Ticket[]): string[] {
  return (ticket.dependsOn ?? []).filter((id) => {
    const other = tickets.find((t) => t.id === id);
    return !other || !isClosed(ctx, other);
  });
}

/**
 * Why the queue should pass over a ticket for now, or undefined when it can run: it waits on an open ticket it
 * depends on, its design is not exported, or its last run stopped blocked and nothing the runner can act on
 * (owner changes or approval) is pending.
 */
export function stuckReason(ctx: Context, ticket: Ticket, tickets: Ticket[]): string | undefined {
  if (ticket.draft) return draftMessage(ctx, ticket.id).replace(`${ticket.id} is `, '').replace(/\.$/, '');
  const waiting = waitsOn(ctx, ticket, tickets);
  if (waiting.length) return `waits on ${waiting.join(', ')}`;
  const designs = missingDesigns(ctx, ticket);
  if (designs.length) return `needs its /design canvas exported first (${designs.join(', ')} missing); runner agents cannot run /design`;
  if (builderRuns(ticket.agentUsage).at(-1)?.outcome === 'Blocked' && !ticket.changes && !ticket.answer && !waitingOnOwner(ticket)) {
    return 'its last run stopped blocked; name it to run it again';
  }
  return undefined;
}

/** A ticket matches when its epic contains any of the comma-separated terms ("design,ratings"). */
export function matchesEpic(ticket: Ticket, epic?: string): boolean {
  if (epic === undefined) return true;
  const terms = epic.split(',').map((term) => term.trim().toLowerCase()).filter(Boolean);
  return terms.length === 0 || terms.some((term) => ticket.epic.toLowerCase().includes(term));
}

export function nextTicket(
  ctx: Context, tickets: Ticket[], epic?: string,
  { includeBacklog = false, onSkip, held, unavailable }: {
    includeBacklog?: boolean;
    onSkip?: (ticket: Ticket, reason: string) => void;
    /** Finished on a branch main does not hold yet: passed over, but still open for dependsOn. */
    held?: ReadonlyMap<string, string>;
    /** Why this run cannot take a ticket now, if it cannot. */
    unavailable?: (ticket: Ticket) => string | undefined;
  } = {},
): Ticket | undefined {
  const { status } = vocabulary(ctx.config);
  const order = [status.inProgress, status.ready, ...includeBacklog ? [status.backlog] : []];
  const pool = tickets.filter((ticket) => matchesEpic(ticket, epic));
  for (const ticket of pool.filter((t) => t.status === status.needsHuman)) onSkip?.(ticket, `waits for your answer: ${ticket.question ?? 'a decision'}`);
  for (const wanted of order) {
    for (const ticket of pool.filter((t) => t.status === wanted)) {
      const branch = held?.get(ticket.id);
      const reason = branch ? `finished on ${branch}, waiting to be merged` : stuckReason(ctx, ticket, tickets) ?? unavailable?.(ticket);
      if (!reason) return ticket;
      onSkip?.(ticket, reason);
    }
  }
  return undefined;
}
