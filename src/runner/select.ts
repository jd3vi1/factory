/** Pick the ticket this run works on, and refuse one that cannot move before any agent time is spent. */
import type { Context } from '../context.ts';
import { mainRef } from '../git/branches.ts';
import { painter, useColor } from '../style.ts';
import { isClosed, missingDesigns, nextTicket, waitsOn } from '../tickets/queue.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { loadTickets, parseTicket } from '../tickets/store.ts';
import { NothingToRun } from './errors.ts';
import { protectedHits } from './protected.ts';
import type { Checkout } from './types.ts';

/**
 * A run that stops records it on its ticket branch, which main never sees until the merge. Read those records
 * so the queue on main skips a ticket whose branch already stopped blocked.
 */
export function withBranchRecords(ctx: Context, tickets: Ticket[]): Ticket[] {
  const { git } = ctx;
  const heads = new Set(git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'));
  return tickets.map((ticket) => {
    if (isClosed(ctx, ticket)) return ticket;
    for (const provider of Object.keys(ctx.providers)) {
      const name = `${provider}/${ticket.id}`;
      if (!heads.has(name) || git('rev-list', '--count', `${mainRef(ctx)}..refs/heads/${name}`) === '0') continue;
      try {
        const copy = parseTicket(ctx, ticket.file, git('show', `refs/heads/${name}:${ctx.config.paths.tickets}/${ticket.file}`));
        return { ...ticket, agentUsage: copy.agentUsage, changes: copy.changes, criteria: copy.criteria, review: copy.review };
      } catch {
        // Renamed or unreadable on the branch: main's copy stands.
      }
    }
    return ticket;
  });
}

/**
 * Tickets finished on a branch that main does not hold yet (git.mode `pr` or `local`): the queue must not run
 * them again. Maps each id to its branch.
 */
export function pendingReleases(ctx: Context, tickets: Ticket[]): Map<string, string> {
  const { git } = ctx;
  const found = new Map<string, string>();
  const heads = new Set(git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n'));
  for (const ticket of tickets) {
    if (isClosed(ctx, ticket)) continue;
    for (const provider of Object.keys(ctx.providers)) {
      const name = `${provider}/${ticket.id}`;
      if (!heads.has(name) || git('rev-list', '--count', `${mainRef(ctx)}..refs/heads/${name}`) === '0') continue;
      try {
        const copy = parseTicket(ctx, ticket.file, git('show', `refs/heads/${name}:${ctx.config.paths.tickets}/${ticket.file}`));
        // In merge mode a finished branch is only held back when protected paths keep it from merging itself.
        if (isClosed(ctx, copy) && (ctx.config.git.mode !== 'merge' || protectedHits(ctx, { base: ctx.git('rev-parse', mainRef(ctx)), file: ticket.file, head: `refs/heads/${name}` }).length)) {
          found.set(ticket.id, name);
        }
      } catch {
        // Renamed or unreadable on the branch.
      }
    }
  }
  return found;
}

export const pendingMessage = (ctx: Context, id: string, branch: string) =>
  `${id} is finished on ${branch} and waits to reach ${ctx.config.git.main}; there is nothing to run. Merge it (git merge --no-ff ${branch}), or delete the branch to run it again.`;

/** Tell the owner why the queue passed a ticket over, so a stuck one is never silent. */
export const logSkip = (ctx: Context) => (ticket: Ticket, reason: string) =>
  ctx.log(painter(useColor()).dim(`Skipping ${ticket.id} (${ticket.title}): ${reason}.`));

/** Undefined when the queue has nothing to run. */
export function selectTicket(ctx: Context, { branch, resumed, named }: Checkout, epic?: string): Ticket | undefined {
  const { main: mainBranch } = ctx.config.git;
  const onMain = branch === mainBranch;
  const tickets = loadTickets(ctx);
  const pending = onMain ? pendingReleases(ctx, tickets) : new Map<string, string>();
  if (named && pending.has(named.id)) throw new NothingToRun(named, pendingMessage(ctx, named.id, pending.get(named.id)!));
  const selected = named && onMain ? tickets.find(({ id }) => id === named.id)
    : onMain ? nextTicket(ctx, withBranchRecords(ctx, tickets), epic, { includeBacklog: true, onSkip: logSkip(ctx), held: pending })
      : tickets.find(({ id }) => id === resumed?.ticketId);
  if (!selected) {
    if (named) throw new Error(`${named.id} is missing from ${mainBranch}. Add its ticket file to ${mainBranch}, then rerun.`);
    if (!onMain) throw new Error(`No ticket matches the current branch ${branch}. Switch with: git switch ${mainBranch}`);
    return undefined;
  }
  if (named && isClosed(ctx, selected)) throw new NothingToRun(selected);
  // A ticket that needs another to land first would only stop blocked again.
  const waiting = waitsOn(ctx, selected, tickets);
  if (waiting.length) {
    const many = waiting.length > 1;
    throw new Error(`${selected.id} waits on ${waiting.join(', ')}, which ${many ? 'are' : 'is'} still open. No agent was run. Finish ${many ? 'them' : 'it'} first, or drop ${many ? 'them' : 'it'} from the ticket's dependsOn (statuses: ${vocabulary(ctx.config).statuses.join(', ')}).`);
  }
  const designs = missingDesigns(ctx, selected);
  if (designs.length) {
    throw new Error(`${selected.id} needs its design made first: ${designs.join(', ')} ${designs.length > 1 ? 'are' : 'is'} missing. No agent was run. Make the canvas with /design in an interactive session, export it (${ctx.config.designs!.command}), then rerun.`);
  }
  return selected;
}
