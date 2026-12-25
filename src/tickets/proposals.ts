/**
 * A plan names the tickets that should follow from it in `proposes`. Approving the plan makes them, linked to it and to
 * each other, so that approved work is always on the board. What was approved without them is a loose end, shown until
 * a person makes the tickets or says that none are wanted.
 */
import type { Context } from '../context.ts';
import { isClosed } from './queue.ts';
import { vocabulary, type Proposal, type Ticket, type TicketData } from './schema.ts';
import { createTicket, loadTickets, updateTicket } from './store.ts';

const ASKS = /\b(?:build|follow-?up|proposed|implementation) tickets\b|\blist of (?:[\w-]+ ){0,3}tickets\b/i;

/** Whether its criteria ask for tickets to follow from it. "Filed" asks the agent to have made them itself. */
export const asksForTickets = (ticket: Pick<TicketData, 'criteria'>) => ticket.criteria.some(({ text }) => ASKS.test(text) && !/\bfiled\b/i.test(text));

/** A ticket whose result is other tickets. */
export const isPlan = (ticket: TicketData) => Boolean(ticket.proposes?.length) || (!ticket.design && asksForTickets(ticket));

/** Proposed, and neither made nor turned down. */
export const openProposals = (ticket: TicketData): Proposal[] => (ticket.proposes ?? []).filter((one) => !one.ticket && !one.dropped);

/** Finished without the tickets it proposes. `count` is null when it was to list some and lists none. */
export function looseEnd(ctx: Context, ticket: Ticket, tickets: Ticket[]): { count: number | null } | undefined {
  if (ticket.status !== vocabulary(ctx.config).status.done) return undefined;
  const open = openProposals(ticket).length;
  if (open) return { count: open };
  // An empty list says that none are wanted.
  return ticket.proposes === undefined && asksForTickets(ticket) && !tickets.some(({ from }) => from === ticket.id) ? { count: null } : undefined;
}

/** What a choice of proposals leaves out that a chosen one needs. Throws, so nothing is made by halves. */
function choose(ctx: Context, plan: Ticket, only: string[] | undefined): Proposal[] {
  const open = openProposals(plan);
  if (!only) return open;
  const known = new Set(open.map(({ key }) => key));
  const unknown = only.filter((key) => !known.has(key));
  if (unknown.length) throw new Error(`${plan.id} proposes no open ticket ${unknown.join(', ')}. It proposes: ${[...known].join(', ') || 'none'}.`);
  const chosen = open.filter(({ key }) => only.includes(key));
  for (const { key, dependsOn = [] } of chosen) {
    const missing = dependsOn.filter((other) => known.has(other) && !only.includes(other));
    if (missing.length) throw new Error(`${key} needs ${missing.join(' and ')}, which you left out. Include ${missing.length > 1 ? 'them' : 'it'}, or leave ${key} out too.`);
  }
  return chosen;
}

/** Those another one needs come first. */
function inOrder(proposals: Proposal[]): Proposal[] {
  const order: Proposal[] = [];
  const visit = (one: Proposal) => {
    if (order.includes(one)) return;
    for (const key of one.dependsOn ?? []) {
      const other = proposals.find((candidate) => candidate.key === key);
      if (other) visit(other);
    }
    order.push(one);
  };
  proposals.forEach(visit);
  return order;
}

/**
 * Makes the tickets a plan proposes in the checkout of `ctx`, and returns them with the plan's new `proposes`, which the
 * caller records. Those left out by `only` are marked as turned down. One made by an earlier try is used again, so
 * trying twice makes nothing twice.
 */
export function createProposed(ctx: Context, plan: Ticket, only?: string[]): { made: Ticket[]; proposes: Proposal[] | undefined } {
  if (!openProposals(plan).length) return { made: [], proposes: plan.proposes };
  const { status, types } = vocabulary(ctx.config);
  const chosen = inOrder(choose(ctx, plan, only));
  const before = loadTickets(ctx);
  const ids = new Map((plan.proposes ?? []).flatMap(({ key, ticket }) => (ticket ? [[key, ticket] as const] : [])));
  const dropped = new Set((plan.proposes ?? []).filter((one) => one.dropped).map(({ key }) => key));
  const made = chosen.map((one) => {
    const { key, title, type, priority, what = '', criteria = [], startHere = [], verify = [], recommended, dependsOn = [] } = one;
    const waits = dependsOn.filter((other) => !dropped.has(other)).map((other) => ids.get(other) ?? other);
    const ticket = before.find((other) => other.from === plan.id && other.title === title)
      ?? createTicket(ctx, type ?? (plan.type === 'design' ? types[0]! : plan.type), priority ?? plan.priority, plan.epic, title, {
        // Built from what the plan holds, so not before that is on main.
        status: status.ready, from: plan.id, what, startHere, verify, criteria: criteria.map((text) => ({ checked: false, text })),
        dependsOn: [...new Set([...isClosed(ctx, plan) ? [] : [plan.id], ...waits])], ...recommended && { recommended },
      });
    ids.set(key, ticket.id);
    return ticket;
  });
  const chosenKeys = new Set(chosen.map(({ key }) => key));
  return {
    made,
    proposes: plan.proposes?.map((one) => (chosenKeys.has(one.key) ? { ...one, ticket: ids.get(one.key)! } : one.ticket || one.dropped ? one : { ...one, dropped: true })),
  };
}

/** For a plan that was finished without a list: the ticket whose agent reads it and writes one, for approval. */
const listing = (ctx: Context, plan: Ticket) => createTicket(ctx, plan.type, plan.priority, plan.epic, `List the tickets for ${plan.id}: ${plan.title}`, {
  status: vocabulary(ctx.config).status.ready, from: plan.id,
  what: `${plan.id}, "${plan.title}", was approved, but no tickets were made for what it plans. Read that ticket and the files it left, and propose one ticket here for each piece of work that is still to be built. Leave out what a ticket exists for already. Build nothing.\n\nWhat ${plan.id} asked for:\n${plan.what || plan.title}`,
  startHere: [`${ctx.config.paths.tickets}/${plan.file}`, ...plan.startHere ?? []],
  criteria: [`The follow-up tickets of ${plan.id} are proposed in this ticket, each with criteria and what it waits for.`, 'The owner approves the proposed tickets.'].map((text) => ({ checked: false, text })),
  ...plan.recommended && { recommended: plan.recommended },
});

/**
 * Makes what a finished plan still proposes. One that lists nothing gets a ticket that has an agent write the list. An
 * empty `only` settles that none are wanted.
 */
export function splitPlan(ctx: Context, plan: Ticket, only?: string[]): Ticket[] {
  const loose = looseEnd(ctx, plan, loadTickets(ctx));
  const { tickets: t } = ctx.commands;
  if (!loose) throw new Error(openProposals(plan).length ? `${plan.id} is not finished. Approving it makes its tickets: ${t} approve ${plan.id}` : `${plan.id} proposes no ticket that is not made.`);
  if (loose.count === null && !only) return [listing(ctx, plan)];
  const { made, proposes } = createProposed(ctx, plan, only);
  updateTicket(ctx, plan.file, () => ({ proposes: proposes ?? [] }));
  return made;
}

export const createdWords = (made: Ticket[]) => (made.length ? ` Created ${made.map(({ id }) => id).join(', ')}.` : '');

/** What an agent is told when its ticket is to propose others. */
export const proposalRule = (path: string) => `This ticket plans work for other tickets. List each one in "proposes" in ${path}, so that approving the plan creates them: { "key": "A", "title": "…", "what": "what to build and why, readable without the plan", "criteria": ["each can be checked"], "dependsOn": ["keys of proposals, or ids of tickets, that must be finished first"], "startHere": ["the plan's files to build from"] }. "type", "priority", "verify" and "recommended" may be given too. Create no ticket yourself. A list only in a README creates nothing. When no ticket should follow, set "proposes": [].`;
