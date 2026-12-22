/** Before a ticket is taken: is there enough left to run it? Asked first, so a refusal leaves main as it was. */
import type { Context } from '../context.ts';
import { agentFor } from '../providers/index.ts';
import { agentSettings } from '../runner/branch.ts';
import type { AgentChoice } from '../runner/types.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { currentSession, estimateFor, refusal, type BudgetError } from './session.ts';

export function budgetRefusal(ctx: Context, ticket: Ticket, choice: AgentChoice, branchProvider?: string): BudgetError | undefined {
  const session = currentSession(ctx);
  // A closed ticket is only published: no agent runs.
  if (!session || ticket.status === vocabulary(ctx.config).status.done) return undefined;
  const { provider, model, effort } = agentFor(agentSettings(ctx), ticket.recommended, choice, branchProvider);
  return refusal(session, ticket.id, estimateFor(ctx, session.limits, { provider: provider.id, model: model.id, effort }));
}

export function assertAffordable(ctx: Context, ticket: Ticket, choice: AgentChoice, branchProvider?: string): void {
  const refused = budgetRefusal(ctx, ticket, choice, branchProvider);
  if (refused) throw refused;
}
