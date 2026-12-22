/** `--handoff`: pass the ticket branch to another agent before anything else looks at it. */
import type { Context } from '../context.ts';
import { painter, useColor } from '../style.ts';
import { readTicket } from '../tickets/store.ts';
import { parseBranch } from './checkout.ts';
import { performHandoff, type Handoff } from './handoff.ts';
import type { AgentChoice, Checkout } from './types.ts';

export type Takeover = { checkout: Checkout; choice: AgentChoice; handedFrom?: string };

export function applyHandoff(ctx: Context, checkout: Checkout, choice: AgentChoice, handoff: Handoff, ticketId?: string): Takeover {
  const p = painter(useColor());
  const id = checkout.resumed?.ticketId ?? (ticketId === undefined ? undefined : readTicket(ctx, ticketId).id);
  if (!id) throw new Error(`--handoff needs a ticket: run it from the ticket branch, or name the ticket (${ctx.commands.run} <id> --handoff ${handoff.provider}).`);
  const plan = performHandoff(ctx, id, handoff.provider, checkout.branch);
  if (plan.action === 'stop') throw new Error(`${id}: ${plan.message}`);
  let handedFrom: string | undefined;
  if (plan.action === 'same') ctx.log(p.dim(`${plan.branch} already belongs to ${handoff.provider}; continuing it.`));
  else {
    handedFrom = plan.fromProvider;
    ctx.log(p.ok(`Handed ${id} from ${plan.fromProvider} to ${handoff.provider}: ${plan.from} is now ${plan.to}.`));
  }
  const branch = ctx.git('branch', '--show-current');
  return {
    checkout: { ...checkout, branch, resumed: parseBranch(ctx, branch) },
    choice: {
      provider: handoff.provider,
      model: handoff.model ?? choice.model,
      effort: handoff.effort ?? choice.effort,
    },
    handedFrom,
  };
}
