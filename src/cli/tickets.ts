/** The ticket commands: list, next, show, new, note, move, recommend, usage, review, approve, changes, handoff. */
import type { Context } from '../context.ts';
import { remembering } from '../git/remembering.ts';
import { splitSpec } from '../providers/index.ts';
import { pendingReleases } from '../runner/select.ts';
import { performHandoff, parseHandoff, recordHandoff } from '../runner/handoff.ts';
import { goingRun, requestHandover } from '../runner/handover.ts';
import { painter, useColor } from '../style.ts';
import { uiBoard } from '../state/state.ts';
import { notRunning, permitted } from '../tickets/allowed.ts';
import { writeBoard } from '../tickets/board.ts';
import { checkDependencies, editTicket, type Edit } from '../tickets/edit.ts';
import { designMissing, designTicket } from '../tickets/design.ts';
import { renderTicketList } from '../tickets/list.ts';
import { answerTicket, needsPerson } from '../tickets/human.ts';
import { withBranchRecords, writeRecord } from '../tickets/records.ts';
import { isClosed, matchesEpic, nextTicket, waitsOn } from '../tickets/queue.ts';
import { createdWords, splitPlan } from '../tickets/proposals.ts';
import { acceptTicket } from '../tickets/accept.ts';
import { ticketWarnings } from '../tickets/quality.ts';
import { addReview, approveTicket, renderReview, requestChanges, reviewPaths } from '../tickets/review.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { addNote, createTicket, loadTickets, moveTicket, readTicket, recommend, ticketPath } from '../tickets/store.ts';
import { brief, formatRecommended, renderTicket, ticketDetails } from '../tickets/views.ts';
import { renderUsageReport } from '../usage/report.ts';
import { attemptRecords } from '../usage/records.ts';
import { renderSuggestions, suggest } from '../usage/suggest.ts';
import { openFiles } from '../open.ts';
import { show } from './output.ts';

export type TicketValues = {
  suggest?: boolean;
  missing?: boolean; folder?: string; only?: string; none?: boolean;
  title?: string; type?: string; priority?: string; what?: string; criterion?: string[]; 'add-criterion'?: string[]; depends?: string; ready?: boolean;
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

/** A warning, never a failure; closed tickets are history. */
function warnAbout(ctx: Context, ticket: Ticket): void {
  if (isClosed(ctx, ticket)) return;
  for (const warning of ticketWarnings(ticket)) ctx.log(painter(useColor()).warn(`Warning: ${ticket.id} has ${warning}.`));
}

/** What a person decides about a ticket is refused while a run writes it: the change would be lost. Agents use the others. */
const DECISIONS = ['answer', 'changes', 'approve', 'split', 'recommend', 'accept'];

/** `--depends 141,142` as ids. An empty text is none. */
const idsIn = (ctx: Context, given: string) => given.split(/[\s,]+/).filter(Boolean).map((one) => readTicket(ctx, one).id);

const keysIn = (only: string | undefined) => only?.split(',').map((key) => key.trim()).filter(Boolean);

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
    const reading = remembering(ctx);
    ctx.log(renderTicketList(reading, withBranchRecords(reading, tickets), { epic, status, columns: process.stdout.columns, styled: color }));
    writeBoard(ctx, tickets);
    return;
  }
  if (DECISIONS.includes(command) && args[0]) notRunning(uiBoard(ctx, []), readTicket(ctx, args[0]).id);
  if (command === 'usage' && json && !values.suggest) throw new Error('usage --json needs --suggest.');
  if (command === 'usage' && values.suggest) {
    const found = suggest(attemptRecords(withBranchRecords(ctx, loadTickets(ctx)).filter((ticket) => matchesEpic(ticket, epic))));
    ctx.log(json ? JSON.stringify(found, null, 2) : renderSuggestions(found));
    return;
  }
  if (command === 'usage') {
    ctx.log(renderUsageReport(ctx, withBranchRecords(ctx, loadTickets(ctx)), { epic, columns: process.stdout.columns, styled: color }));
  } else if (command === 'next') {
    const tickets = loadTickets(ctx);
    const reading = remembering(ctx);
    const current = withBranchRecords(reading, tickets);
    const held = pendingReleases(reading, tickets);
    const t = nextTicket(reading, current, epic, { held });
    if (json) printJson(ctx, t, field);
    else if (!t) console.log(p.dim(`Nothing in progress or ready${epic ? ` in an epic matching "${epic}"` : ''}.`));
    else show(ctx, full ? renderTicket(t) : brief(ctx, t));
    if (!json) for (const other of current.filter((one) => matchesEpic(one, epic))) {
      const branch = held.get(other.id), message = branch || !isClosed(ctx, other) ? needsPerson(ctx, other, branch) : undefined;
      if (message) console.log(p.warn(`\n${message}`));
    }
  } else if (command === 'note' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    addNote(ctx, t, args.slice(1).join(' '));
    console.log(p.ok(`Noted on ${p.bold(t.id)}.`));
  } else if (command === 'review' && args.length >= 1) {
    const own = readTicket(ctx, args[0]);
    // What a run left to look at, and its question, are on its branch. A file is added where the command is run.
    const t = args[1] === 'add' ? own : withBranchRecords(ctx, [own])[0]!;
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
    const approved = answerTicket(ctx, t, args.slice(1).join(' '));
    writeBoard(ctx);
    console.log(p.ok(`${approved ? `Approved ${p.bold(t.id)}` : `Recorded the answer for ${p.bold(t.id)}`}; it is ready.${createdWords(approved ?? [])}`));
    console.log(p.dim(`Resume with ${p.command(`${ctx.commands.run} --once`)}.`));
  } else if (command === 'changes' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    requestChanges(ctx, t, args.slice(1).join(' '));
    writeBoard(ctx);
    console.log(p.ok(`Recorded the changes for ${p.bold(t.id)}.`));
    console.log(p.dim(`Resume with ${p.command(`${ctx.commands.run} --once`)} and the agent will make them.`));
  } else if (command === 'approve' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    const { count, made } = approveTicket(ctx, t, { only: keysIn(values.only) });
    writeBoard(ctx);
    console.log(p.ok(`${p.bold(t.id)}: ticked ${count} owner-approval ${count === 1 ? 'criterion' : 'criteria'}.${createdWords(made)}`) + `\n  Resume with: ${p.command(`${ctx.commands.run} --once`)}`);
  } else if (command === 'split' && args.length >= 1) {
    if (values.none && values.only !== undefined) throw new Error('Use --only or --none, not both.');
    const t = readTicket(ctx, args[0]);
    const made = splitPlan(ctx, t, values.none ? [] : keysIn(values.only));
    writeBoard(ctx);
    for (const one of made) console.log(p.ok(`Created ${p.bold(one.id)}`) + ` ${one.title}`);
    if (!made.length) console.log(p.ok(`No tickets follow from ${p.bold(t.id)}.`));
  } else if (command === 'recommend' && args.length >= 3) {
    const t = readTicket(ctx, args[0]);
    const { agent, model, effort } = splitSpec(args[1]!) ?? {};
    if (!agent || !model) throw new Error('Give the agent and model as <agent>/<model>[/<effort>], e.g. claude/opus/high. For OpenCode: opencode/<model>[#<effort>].');
    const updated = recommend(ctx, t, { agent, model, ...(effort && { effort }), why: args.slice(2).join(' ') });
    console.log(p.ok(`${p.bold(t.id)}: ${formatRecommended(updated.recommended)}`));
  } else if (command === 'handoff' && args.length >= 2) {
    const t = readTicket(ctx, args[0]);
    const to = parseHandoff(ctx.providers, args[1]!);
    // The branch of a run that is going is the run's to rename.
    if (goingRun(ctx, t.id)) {
      requestHandover(ctx, t.id, to);
      console.log(p.ok(`Handing ${p.bold(t.id)} to ${to.provider}: the run that waits for it goes on in a moment.`) + `\n  Follow it with: ${p.command(`${ctx.commands.tickets} status`)}`);
      return;
    }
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
    const dependsOn = checkDependencies(loadTickets(ctx), idsIn(ctx, values.depends ?? ''));
    const ticket = createTicket(ctx, type, priority, epic!, title, {
      ...values.what !== undefined && { what: values.what },
      ...values.criterion && { criteria: values.criterion.map((text) => ({ checked: false, text })) },
      ...dependsOn.length && { dependsOn },
      ...values.ready && { status: vocabulary(ctx.config).status.ready },
    });
    writeBoard(ctx);
    console.log(p.ok(`Created ${p.bold(ticketPath(ctx, ticket))}`));
    warnAbout(ctx, ticket);
  } else if (command === 'edit' && args.length >= 1) {
    const t = readTicket(ctx, args[0]);
    const { title, type, priority, what, criterion, depends, 'add-criterion': more } = values;
    const edit: Edit = {
      title, type, priority, epic, what,
      ...(criterion || more) && { criteria: [...criterion ?? t.criteria.map(({ text }) => text), ...more ?? []] },
      ...depends !== undefined && { dependsOn: idsIn(ctx, depends) },
    };
    if (Object.values(edit).every((value) => value === undefined)) throw new Error(`Say what to change, e.g. ${ctx.commands.tickets} edit ${t.id} --title "<text>". See ${ctx.commands.tickets} help edit.`);
    const board = uiBoard(ctx, []);
    permitted(ctx, board, t.id, 'edit');
    const saved = editTicket(ctx, t, board.tickets, edit);
    writeBoard(ctx);
    console.log(p.ok(`Saved ${p.bold(t.id)}.`));
    warnAbout(ctx, saved);
  } else if (command === 'design') {
    if (values.missing ? args.length || values.folder !== undefined : !args.length) throw new Error(`Name one ticket, or use --missing alone: ${ctx.commands.tickets} design <id> ["<what to change>"], or ${ctx.commands.tickets} design --missing`);
    const { made, joined } = values.missing ? designMissing(ctx, () => loadTickets(ctx))
      : designTicket(ctx, readTicket(ctx, args[0]), loadTickets(ctx), { changes: args.slice(1).join(' '), folder: values.folder });
    writeBoard(ctx);
    for (const one of made) console.log(p.ok(`Created ${p.bold(one.id)}`) + ` ${one.title} ${p.dim(`(${one.design})`)}`);
    for (const one of joined) console.log(`${p.bold(one.id)} draws ${one.design} already; the ticket now waits for it.`);
    if (!made.length && !joined.length) console.log(p.dim('No open ticket is missing its design.'));
    // Those that wait for another design cannot be drawn until that one is approved.
    const now = loadTickets(ctx);
    const all = [...new Map([...made, ...joined].map((one) => [one.id, one])).values()];
    const ids = all.filter((one) => !waitsOn(ctx, one, now).length).map((one) => one.id);
    if (ids.length && ids.length < all.length) console.log(p.dim(`${all.length - ids.length} of them wait for another design to be approved first.`));
    if (ids.length) console.log(p.dim(`Draw ${ids.length > 1 ? 'them' : 'it'} with ${p.command(`${ctx.commands.run} ${ids.join(' ')} --parallel ${Math.min(ids.length, 2)}`)}, then look: ${p.command(`${ctx.commands.tickets} review ${ids[0]} --open`)}`));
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
