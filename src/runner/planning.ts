/** The first run of a ticket under plan approval: an agent writes a short plan and changes nothing. */
import type { Context } from '../context.ts';
import { RESULT_SCHEMA } from '../providers/types.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { addNote, updateTicket } from '../tickets/store.ts';
import { ticketContext } from '../tickets/views.ts';
import { runAside } from './aside.ts';
import { recordUsage } from './attempt.ts';
import { askHuman, NeedsHuman } from './human.ts';
import { reload, type TicketRun } from './types.ts';

const planPrompt = (ctx: Context, ticket: Ticket) => [
  `You are planning ticket ${ticket.id}, not building it yet. Read ${ctx.config.paths.guide} if it exists and what the ticket points to.`,
  'Write a short plan in handoff: the files you would change, the checks you would run, and what the deliverable is. Change no file; you work in a throwaway copy. Return status "ready" with the plan, or "blocked" with a question if only a person can decide something first.',
  ticketContext(ctx, ticket),
].join('\n\n');

/** Always ends by throwing: `NeedsHuman` once the plan or a question is stored, or why there is none. */
export async function planTicket(ctx: Context, run: TicketRun): Promise<never> {
  const p = painter(useColor());
  const ticket = reload(ctx, run.ticket)!;
  const { agent } = run;
  ctx.log(`\n${p.bold(`Planning ${ticket.id}`)} ${p.dim(`(${agent.provider.name}, ${agent.model.id}, ${agent.effort} effort)`)}`);
  const { attempt, changed } = await runAside(ctx, run, agent, {
    prompt: planPrompt(ctx, ticket), schema: RESULT_SCHEMA, name: `plan-${(ticket.agentUsage?.length ?? 0) + 1}`, phase: 'planning', role: 'plan',
  });
  if (changed.length) ctx.log(p.fail(`The planning run changed files; they were thrown away: ${changed.join(', ')}.`));
  const result = attempt.failure ? undefined : attempt.result;
  const plan = result?.status === 'ready' ? result.handoff.trim() : '';
  const question = result?.status === 'blocked' ? result.question : undefined;
  recordUsage(ctx, run, reload(ctx, run.ticket)!, plan ? 'Planned' : question ? 'Blocked' : 'Plan failed', attempt, {}, { role: 'plan' });
  if (question) askHuman(ctx, run, question);
  if (!plan) throw new Error(`There is no plan for ${ticket.id} (${attempt.failure ?? result?.handoff ?? 'no result'}). No code was changed. Rerun with ${ctx.commands.run} ${ticket.id}.`);
  addNote(ctx, reload(ctx, run.ticket)!, `Plan: ${plan.slice(0, 700)}`);
  updateTicket(ctx, ticket.file, () => ({
    status: vocabulary(ctx.config).status.needsHuman,
    plan: { text: plan, approved: false },
    question: `Is the plan right? Read it with ${ctx.commands.tickets} show ${ticket.id}.`,
    answer: undefined,
  }));
  writeBoard(ctx);
  throw new NeedsHuman(ticket.id, plan);
}
