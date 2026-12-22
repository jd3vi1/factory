/** The ticket commands: list, next, show, new, note, move, recommend, usage, review, approve, changes, handoff. */
import type { Context } from '../context.ts';
import { pendingReleases } from '../runner/select.ts';
import { performHandoff, parseHandoff, recordHandoff } from '../runner/handoff.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { renderTicketList } from '../tickets/list.ts';
import { answerTicket, waitingMessage } from '../tickets/human.ts';
import { withBranchRecords, writeRecord } from '../tickets/records.ts';
import { isClosed, matchesEpic, nextTicket } from '../tickets/queue.ts';
import { acceptTicket } from '../tickets/accept.ts';
import { ticketWarnings } from '../tickets/quality.ts';
import { addReview, approveTicket, renderReview, requestChanges, reviewPaths } from '../tickets/review.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { addNote, createTicket, loadTickets, moveTicket, readTicket, recommend, ticketPath } from '../tickets/store.ts';
import { brief, formatRecommended, renderTicket, ticketDetails } from '../tickets/views.ts';
import { renderUsageReport } from '../usage/report.ts';
import { renderSuggestions, suggest, type AttemptRecord } from '../usage/suggest.ts';
import { openFiles } from './open.ts';
import { show } from './output.ts';

export type TicketValues = {
  suggest?: boolean;
  epic?: string; status?: string; field?: string; full?: boolean; brief?: boolean; json?: boolean; open?: boolean;
};

function printJson(ctx: Context, ticket: Ticket | undefined, field: string | undefined): void {
  if (!ticket) {
    ctx.log('null');
    return;
  }
  if (field === 'agentUsage') {
    ctx.log(JSON.stringify(ticket.agentUsage ?? []));
    return;
  }
  const details = ticketDetails(ctx, ticket);
  if (field !== undefined && !Object.hasOwn(details, field)) throw new Error(`Unknown ticket field: ${field}. Fields: ${Object.keys(details).join(', ')}, agentUsage.`);
  ctx.log(JSON.stringify(field === undefined ? details : details[field as keyof typeof details]));
}

/** The recorded runs as the suggestions read them. One that never started says nothing about the agent. */
function attemptRecords(ctx: Context, tickets: Ticket[]): AttemptRecord[] {
  return tickets.flatMap((ticket) => {
    const records: AttemptRecord[] = [];
    for (const run of ticket.agentUsage ?? []) {
      // A review's notes say what the run before it got wrong; its own numbers are not the builder's.
      const built = records.at(-1);
      if (built && run.reviewNotes) built.reviewNotes = [...built.reviewNotes ?? [], ...run.reviewNotes];
      if (run.role || run.outcome === 'Did not start' || run.outcome === 'Running' || run.stopReason === 'interrupted' || run.stopReason === 'usage-limit') continue;
      records.push({
        ticket: ticket.id, epic: ticket.epic, type: ticket.type, agent: run.provider, model: run.model, effort: run.effort, startedAt: run.startedAt,
        passed: run.outcome === 'Check passed', seconds: run.seconds, cost: run.cost, gateFailure: run.gateFailure,
      });
    }
    return records;
  });
}

/** A warning, never a failure; closed tickets are history. */
function warnAbout(ctx: Context, ticket: Ticket): void {
  if (isClosed(ctx, ticket)) return;
  for (const warning of ticketWarnings(ticket)) ctx.log(painter(useColor()).warn(`Warning: ${ticket.id} has ${warning}.`));
}

/** `command` is undefined for a bare `factory`, which lists. The caller has checked the arguments it needs. */
export function runTicketCommand(ctx: Context, command: string, args: string[], values: TicketValues): void {
  const color = useColor();
  const p = painter(color);
  const { statuses, types, priorities } = vocabulary(ctx.config);
  const { full, brief: short, epic, json, field, status } = values;
  if (field !== undefined && !json) throw new Error('--field requires --json.');
  if (json && (full || short) && command !== 'next') throw new Error('--json cannot be combined with --brief or --full.');
  if (command === 'list' || command === 'all') {
    if (status !== undefined && !statuses.includes(status)) throw new Error(`--status must be one of ${statuses.join(', ')}.`);
    const tickets = loadTickets(ctx);
    ctx.log(renderTicketList(ctx, withBranchRecords(ctx, tickets), { epic, status, columns: process.stdout.columns, styled: color }));
    writeBoard(ctx, tickets);
    return;
  }
  if (command === 'usage' && json && !values.suggest) throw new Error('usage --json needs --suggest.');
  if (command === 'usage' && values.suggest) {
    const found = suggest(attemptRecords(ctx, loadTickets(ctx).filter((ticket) => matchesEpic(ticket, epic))));
    ctx.log(json ? JSON.stringify(found, null, 2) : renderSuggestions(found));
    return;
  }
  if (command === 'usage') {
    ctx.log(renderUsageReport(ctx, loadTickets(ctx), { epic, columns: process.stdout.columns, styled: color }));
  } else if (command === 'next') {
    const tickets = loadTickets(ctx);
    const current = withBranchRecords(ctx, tickets);
    const t = nextTicket(ctx, current, epic, { held: pendingReleases(ctx, tickets) });
    if (json) printJson(ctx, t, field);
    else if (!t) console.log(p.dim(`Nothing in progress or ready${epic ? ` in an epic matching "${epic}"` : ''}.`));
    else show(ctx, full ? renderTicket(t) : brief(ctx, t));
    const waiting = current.filter((other) => other.status === vocabulary(ctx.config).status.needsHuman && matchesEpic(other, epic));
    if (!json) for (const other of waiting) console.log(p.warn(`\n${waitingMessage(ctx, other)}`));
  } else if (command === 'note' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    addNote(ctx, t, args.slice(1).join(' '));
    console.log(p.ok(`Noted on ${p.bold(t.id)}.`));
  } else if (command === 'review' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    if (args[1] === 'add') {
      if (args.length < 4) throw new Error(`Usage: ${ctx.commands.tickets} review <id> add <path> <what to check>`);
      addReview(ctx, t, args[2]!, args.slice(3).join(' '));
      console.log(p.ok(`Added ${p.bold(args[2]!)} to ${p.bold(t.id)}'s review list.`));
    } else {
      ctx.log(renderReview(ctx, t, { styled: color }));
      if (values.open) {
        const failed = openFiles(reviewPaths(ctx, t));
        if (failed.length) console.log(p.fail(`Could not open: ${failed.join(', ')}`));
      }
    }
  } else if (command === 'answer' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    answerTicket(ctx, t, args.slice(1).join(' '));
    writeBoard(ctx);
    console.log(p.ok(`Recorded the answer for ${p.bold(t.id)}; it is ready.`));
    console.log(p.dim(`Resume with ${p.command(`${ctx.commands.run} --once`)}.`));
  } else if (command === 'changes' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    requestChanges(ctx, t, args.slice(1).join(' '));
    writeBoard(ctx);
    console.log(p.ok(`Recorded the changes for ${p.bold(t.id)}.`));
    console.log(p.dim(`Resume with ${p.command(`${ctx.commands.run} --once`)} and the agent will make them.`));
  } else if (command === 'approve' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    const count = approveTicket(ctx, t);
    writeBoard(ctx);
    console.log(p.ok(`${p.bold(t.id)}: ticked ${count} owner-approval ${count === 1 ? 'criterion' : 'criteria'}.`) + `\n  Resume with: ${p.command(`${ctx.commands.run} --once`)}`);
  } else if (command === 'recommend' && args.length >= 3) {
    const t = readTicket(ctx, args[0]);
    const [agent, model, effort, extra] = args[1]!.split('/');
    if (!agent || !model || extra !== undefined) throw new Error('Give the agent and model as <agent>/<model>[/<effort>], e.g. claude/opus/high.');
    const updated = recommend(ctx, t, { agent, model, ...(effort && { effort }), why: args.slice(2).join(' ') });
    console.log(p.ok(`${p.bold(t.id)}: ${formatRecommended(updated.recommended)}`));
  } else if (command === 'handoff' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    const to = parseHandoff(ctx.providers, args[1]!);
    const plan = performHandoff(ctx, t.id, to.provider, ctx.git('branch', '--show-current'));
    if (plan.action === 'stop') throw new Error(plan.message);
    if (plan.action === 'same') console.log(p.dim(`${plan.branch} already belongs to ${to.provider}.`));
    else {
      recordHandoff(ctx, t, plan.fromProvider, to);
      writeBoard(ctx);
      console.log(p.ok(`${p.bold(t.id)}: ${plan.from} is now ${plan.to}.`) + `\n  Continue with: ${p.command(`${ctx.commands.run} --handoff ${args[1]}`)}`);
    }
  } else if (command === 'show') {
    const t = withBranchRecords(ctx, [readTicket(ctx, args[0])])[0]!;
    if (json) printJson(ctx, t, field);
    else if (short) show(ctx, brief(ctx, t));
    else show(ctx, renderTicket(t));
    if (!json) warnAbout(ctx, t);
  } else if (command === 'new' && args.length >= 4) {
    const [type, priority, epic, ...words] = args;
    if (!type || !types.includes(type)) throw new Error(`type must be one of ${types.join(', ')}`);
    if (!priority || !priorities.includes(priority)) throw new Error(`priority must be one of ${priorities.join(', ')}`);
    const title = words.join(' ');
    const ticket = createTicket(ctx, type, priority, epic!, title);
    writeBoard(ctx);
    console.log(p.ok(`Created ${p.bold(ticketPath(ctx, ticket))}`));
    warnAbout(ctx, ticket);
  } else if (command === 'accept' && args.length >= 1) {
    const message = acceptTicket(ctx, readTicket(ctx, args[0]));
    writeBoard(ctx);
    console.log(p.ok(message));
  } else if (command === 'move' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    const status = args[1]!;
    if (!statuses.includes(status)) throw new Error(`status must be one of ${statuses.join(', ')}`);
    // A ticket that waits on a person is recorded on its branch; move it there, and drop the question.
    if (withBranchRecords(ctx, [t])[0]!.status === vocabulary(ctx.config).status.needsHuman) {
      writeRecord(ctx, t, (data) => ({ status, version: args[2] ?? data.version, question: undefined, answer: undefined }));
    } else moveTicket(ctx, t, status, args[2]);
    writeBoard(ctx);
    console.log(p.ok(`${p.bold(t.id)} is ${status}.`));
  }
}
