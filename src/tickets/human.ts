/** A person's side of a ticket that waits on them: answer a question, or move it on. */
import type { Context } from '../context.ts';
import { withBranchRecords, writeRecord } from './records.ts';
import { vocabulary, type Ticket } from './schema.ts';
import { today } from './store.ts';

/** Record the answer and make the ticket ready. An answer to a plan approves it, with the answer as guidance. */
export function answerTicket(ctx: Context, ticket: Ticket, answer: string): Ticket {
  const { status } = vocabulary(ctx.config);
  const [current] = withBranchRecords(ctx, [ticket]);
  if (current!.status !== status.needsHuman) {
    throw new Error(`${ticket.id} is not waiting for an answer. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  }
  if (!answer.trim()) throw new Error(`Say what to answer: ${ctx.commands.tickets} answer ${ticket.id} "<text>"`);
  return writeRecord(ctx, ticket, (data) => ({
    status: status.ready,
    answer: answer.trim(),
    ...data.plan && !data.plan.approved && { plan: { ...data.plan, approved: true } },
    notes: [...(data.notes ?? []), { date: today(), text: `Answered "${data.question ?? ''}": ${answer.trim().replace(/\s+/g, ' ')}` }],
  }));
}

export const waitingMessage = (ctx: Context, ticket: Ticket) =>
  `${ticket.id} needs you: ${ticket.question ?? 'a decision'}\n  Answer with: ${ctx.commands.tickets} answer ${ticket.id} "<text>"`
  + (ticket.plan && !ticket.plan.approved ? `\n  Or approve the plan: ${ctx.commands.tickets} accept ${ticket.id}` : '');
