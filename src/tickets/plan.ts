/** Plan approval (`plan.approval`): what a written plan means for a ticket, and the person's yes to it. */
import type { Context } from '../context.ts';
import { builderRuns } from '../usage/usage.ts';
import { withBranchRecords, writeRecord } from './records.ts';
import { vocabulary, type Ticket } from './schema.ts';
import { today } from './store.ts';

/** Whether the next run plans instead of building. A ticket already worked on is not sent back to plan. */
export const needsPlan = (ctx: Context, ticket: Ticket) =>
  ctx.config.plan.approval && !ticket.design && !ticket.plan?.approved && !builderRuns(ticket.agentUsage).length;

/** The ticket waits for a person to approve its plan. */
export function planWaiting(ctx: Context, ticket: Ticket): boolean {
  const current = withBranchRecords(ctx, [ticket])[0]!;
  return current.status === vocabulary(ctx.config).status.needsHuman && current.plan !== undefined && !current.plan.approved;
}

/** `factory accept <id>` for a plan: the next run builds from it. Returns what to tell the person. */
export function acceptPlan(ctx: Context, ticket: Ticket): string {
  if (!planWaiting(ctx, ticket)) throw new Error(`${ticket.id} has no plan waiting. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  const { ready } = vocabulary(ctx.config).status;
  writeRecord(ctx, ticket, (data) => ({
    status: ready,
    plan: { text: data.plan!.text, approved: true },
    question: undefined,
    answer: undefined,
    notes: [...(data.notes ?? []), { date: today(), text: 'Plan approved.' }],
  }));
  return `${ticket.id} is ${ready}. The next run builds from the plan: ${ctx.commands.run} ${ticket.id}.`;
}
