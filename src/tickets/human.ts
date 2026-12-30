/** A person's side of a ticket that waits on them: answer a question, or move it on. */
import type { Context } from '../context.ts';
import { createProposed } from './proposals.ts';
import { withBranchRecords, writeRecord } from './records.ts';
import { approval, approvesWith, asksApproval, missesChoice, sayWhich, waitingOnOwner } from './review.ts';
import { vocabulary, type Ticket, type TicketData } from './schema.ts';
import { today } from './store.ts';

/** The choices belonged to the question that is answered now, not to the next one. */
export const withoutChoices = ({ plain }: TicketData): Partial<TicketData> => (plain?.choices ? { plain: { ...plain, choices: undefined } } : {});

/**
 * Record the answer and make the ticket ready. An answer to a plan approves it, with the answer as guidance. A plain yes
 * to a question that asks for the owner's approval is that approval, which makes the tickets a plan proposes. Returns those,
 * or undefined when it was no approval. A plain yes to a question that asks which one is refused: it would lose the choice.
 */
export function answerTicket(ctx: Context, ticket: Ticket, answer: string): Ticket[] | undefined {
  const { status } = vocabulary(ctx.config);
  const [current] = withBranchRecords(ctx, [ticket]);
  if (current!.status !== status.needsHuman) {
    throw new Error(`${ticket.id} is not waiting for an answer. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  }
  if (!answer.trim()) throw new Error(`Say what to answer: ${ctx.commands.tickets} answer ${ticket.id} "<text>"`);
  if (missesChoice(current!, answer)) throw new Error(sayWhich(ctx, current!));
  const approved = approvesWith(current!, answer);
  const { made, proposes } = approved ? createProposed(ctx, current!) : { made: undefined, proposes: undefined };
  writeRecord(ctx, ticket, (data) => {
    const notes = [...(data.notes ?? []), { date: today(), text: `Answered "${data.question ?? ''}": ${answer.trim().replace(/\s+/g, ' ')}` }];
    return {
      status: status.ready,
      answer: answer.trim(),
      ...withoutChoices(data),
      ...data.plan && !data.plan.approved && { plan: { ...data.plan, approved: true } },
      notes,
      ...approved && approval({ ...data, notes }),
      ...proposes && { proposes },
    };
  });
  return made;
}

/** What a ticket waits on a person for, and the command for it, as the board has it. `branch` holds finished work. */
export function needsPerson(ctx: Context, ticket: Ticket, branch?: string): string | undefined {
  const { tickets } = ctx.commands, asks = ticket.status === vocabulary(ctx.config).status.needsHuman;
  if (branch) return `${ticket.id} is finished on ${branch}.\n  Look at it: ${tickets} review ${ticket.id}\n  Merge it: ${tickets} merge ${ticket.id}`;
  if (asks) return ticket.answer ? undefined : waitingMessage(ctx, ticket);
  if (ticket.draft || !waitingOnOwner(ctx, ticket)) return undefined;
  return `${ticket.id} needs your approval: ${ticket.title}\n  Look at it: ${tickets} review ${ticket.id}\n  Approve it: ${tickets} approve ${ticket.id}`;
}

export const waitingMessage = (ctx: Context, ticket: Ticket) =>
  `${ticket.id} needs you: ${ticket.question ?? 'a decision'}\n  Answer with: ${ctx.commands.tickets} answer ${ticket.id} "<text>"`
  + (ticket.plan && !ticket.plan.approved ? `\n  Or approve the plan: ${ctx.commands.tickets} accept ${ticket.id}` : '')
  + (asksApproval(ctx, ticket) ? `\n  Or approve it: ${ctx.commands.tickets} approve ${ticket.id}` : '');
