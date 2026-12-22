/**
 * `factory accept <id>`: the owner's yes to something the factory proposed. Each kind of proposal is one
 * acceptor; add to the list to make `accept` handle another (a plan, say).
 */
import type { Context } from '../context.ts';
import { acceptPlan, planWaiting } from './plan.ts';
import { vocabulary, type Ticket } from './schema.ts';
import { today, updateTicket } from './store.ts';

export type Acceptor = {
  applies(ctx: Context, ticket: Ticket): boolean;
  /** Makes the change and returns what to tell the person. */
  accept(ctx: Context, ticket: Ticket): string;
};

const draft: Acceptor = {
  applies: (_ctx, ticket) => ticket.draft === true,
  accept(ctx, ticket) {
    const { ready } = vocabulary(ctx.config).status;
    updateTicket(ctx, ticket.file, (current) => ({
      draft: undefined,
      status: ready,
      notes: [...(current.notes ?? []), { date: today(), text: 'Draft accepted.' }],
    }));
    return `${ticket.id} is ${ready}. Run it with ${ctx.commands.run} ${ticket.id}.`;
  },
};

const plan: Acceptor = {
  applies: (ctx, ticket) => planWaiting(ctx, ticket),
  accept: (ctx, ticket) => acceptPlan(ctx, ticket),
};

export const acceptors: Acceptor[] = [draft, plan];

export function acceptTicket(ctx: Context, ticket: Ticket): string {
  const { done, wontfix } = vocabulary(ctx.config).status;
  if (ticket.status === done || ticket.status === wontfix) throw new Error(`${ticket.id} is ${ticket.status}; there is nothing to accept.`);
  const found = acceptors.find((acceptor) => acceptor.applies(ctx, ticket));
  if (!found) throw new Error(`${ticket.id} has nothing waiting to be accepted. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  return found.accept(ctx, ticket);
}

/** Why nothing may run a draft. */
export const draftMessage = (ctx: Context, id: string) =>
  `${id} is a draft. Read it (${ctx.commands.tickets} show ${id}), then accept it (${ctx.commands.tickets} accept ${id}) or drop it (${ctx.commands.tickets} move ${id} ${vocabulary(ctx.config).status.wontfix}).`;
