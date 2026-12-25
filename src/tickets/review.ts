/** The owner's side of a ticket: approval criteria, files to look at, and requested changes. */
import { isAbsolute, relative, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { painter } from '../style.ts';
import { createProposed } from './proposals.ts';
import { withBranchRecords, writeRecord } from './records.ts';
import { builderRuns } from '../usage/usage.ts';
import { vocabulary, type Ticket, type TicketData } from './schema.ts';
import { today, updateTicket } from './store.ts';

const APPROVAL = /owner.*approv|approv.*owner/i;

/** Whether a criterion is the owner's to approve. */
export const isApproval = (text: string) => APPROVAL.test(text);

/** Unticked criteria that wait on the owner rather than on code. */
export const approvalCriteria = (ticket: Ticket) => ticket.criteria.filter(({ checked, text }) => !checked && APPROVAL.test(text));

/** True when every criterion still open is the owner's to approve and no changes were asked for. */
export function onlyApprovalLeft(ticket: TicketData): boolean {
  if (ticket.changes) return false;
  const open = ticket.criteria.filter(({ checked }) => !checked);
  return open.length > 0 && open.every(({ text }) => APPROVAL.test(text));
}

const ASKS_APPROVAL = /\bapprove\b|\byour approval\b|\bowner['’]?s approval\b|\blooks? (?:good|right)\b/i;
const YES = /^(?:yes|yep|yeah|ok|okay|sure|lgtm|approve|approved|i approve|(?:it |this |that |all )?looks? (?:good|great|fine|right)|all good|good|great|perfect|go ahead|ship it|good to go)(?: (?:it|this|that|to me|as drawn|as is))?$/;

/** The agent asked for the approval as a question. A plan that waits is accepted in its own way. */
export const asksApproval = (ctx: Context, ticket: TicketData) =>
  ticket.status === vocabulary(ctx.config).status.needsHuman && approvalQuestion(ticket);
const approvalQuestion = (ticket: TicketData) =>
  !(ticket.plan && !ticket.plan.approved) && !asksChoice(ticket) && onlyApprovalLeft(ticket) && ASKS_APPROVAL.test(ticket.question ?? '');

/** "Which design", "choose one", "A, B or C". Not "the page, which is new", or "where people choose a size". */
const WHICH = /(?:^|[.!?:;]\s+|\band\s+)which\b|\bwhich\s+(?:one|of|option|design|version)\b|(?:^|[.!?:;]\s+|\byou\s+)(?:please\s+)?(?:choose|pick|prefer)\b|\bapprove\s+one of\b/i;
const LETTERS = /\bA\b[^?]*\bor\s+(?:option\s+)?[B-H]\b/;
const questionChooses = (question = '') => WHICH.test(question) || LETTERS.test(question);

/** Whether an approval criterion is met by naming one of several. A design ticket's drawing is approved as a whole. */
export const approvesOneOf = (ticket: TicketData) =>
  !ticket.design && ticket.criteria.some(({ checked, text }) => !checked && APPROVAL.test(text) && /\bone of\b|\bwhich\b/i.test(text));

/** Whether the owner has to say which one, so that a yes alone would lose the choice. */
export const asksChoice = (ticket: TicketData) => questionChooses(ticket.question) || approvesOneOf(ticket);

/** Whether these words, all of them, say yes to a question that asks for the approval. Anything more is for the agent to read. */
export function approvesWith(ticket: TicketData, answer: string | undefined): boolean {
  return approvalQuestion(ticket) && saysYes(answer);
}

/** A yes that names nothing, to a question that asks which one. */
export const missesChoice = (ticket: TicketData, answer: string) => questionChooses(ticket.question) && saysYes(answer);

function saysYes(answer: string | undefined): boolean {
  if (!answer || answer.includes('?')) return false;
  const parts = answer.toLowerCase().split(/[\n,.!;]+/).map((part) => part.replace(/\b(?:thanks|thank you|please)\b/g, '').replace(/[^a-z\s]+$/, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => YES.test(part));
}

export const sayWhich = (ctx: Context, ticket: Ticket) =>
  `${ticket.id} asks you to choose, so say which one: ${ticket.question ?? ''}\n  ${ctx.commands.tickets} answer ${ticket.id} "<which one, and anything to change>"`;

/** What approving changes on a ticket. */
export const approval = (data: TicketData) => ({
  criteria: data.criteria.map((c) => (!c.checked && APPROVAL.test(c.text) ? { ...c, checked: true } : c)),
  review: undefined,
  changes: undefined,
  notes: [...(data.notes ?? []), { date: today(), text: 'Owner approved.' }],
});

export function addReview(ctx: Context, ticket: Ticket, path: string, what: string): Ticket {
  return updateTicket(ctx, ticket.file, (current) => ({
    review: [...(current.review ?? []).filter((item) => item.path !== path), { path, what: what.trim() }],
  }));
}

/**
 * Tick the owner-approval criteria, clear the review list and leave a note. The tickets a plan proposes are made first, in
 * the checkout of `board`, so that it is never approved without them; `only` leaves some out.
 */
export function approveTicket(ctx: Context, ticket: Ticket, { only, board = ctx }: { only?: string[]; board?: Context } = {}): { count: number; made: Ticket[] } {
  // A run records its progress on its branch, so the approval has to land there too.
  const newest = withBranchRecords(ctx, [ticket])[0]!;
  const pending = approvalCriteria(newest);
  if (!pending.length) throw new Error(`${ticket.id} has no owner-approval criterion waiting. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  if (newest.status === vocabulary(ctx.config).status.needsHuman && asksChoice(newest)) throw new Error(sayWhich(ctx, newest));
  const { made, proposes } = createProposed(board, newest, only);
  writeRecord(ctx, ticket, (current) => ({
    ...approval(current),
    ...proposes && { proposes },
    // Approving also answers the question that asked for it, or the ticket would go on waiting.
    ...asksApproval(ctx, current) && { status: vocabulary(ctx.config).status.ready, answer: 'Approved.' },
  }));
  return { count: pending.length, made };
}

/** Record what the owner wants changed. The next run hands it to the agent instead of asking for approval again. */
export function requestChanges(ctx: Context, ticket: Ticket, changes: string): void {
  if (!changes.trim()) throw new Error(`Say what should change: ${ctx.commands.tickets} changes <id> "<what to change>"`);
  writeRecord(ctx, ticket, (current) => ({
    changes: changes.trim(),
    ...asksApproval(ctx, current) && { status: vocabulary(ctx.config).status.ready, answer: changes.trim() },
    notes: [...(current.notes ?? []), { date: today(), text: `Owner asked for changes: ${changes.trim()}` }],
  }));
}

/** Forget the requested changes once they have been handed to the agent (the note stays). */
export function clearChanges(ctx: Context, ticket: Ticket): void {
  updateTicket(ctx, ticket.file, () => ({ changes: undefined }));
}

/** The recorded review files, else local links in the latest note (`[text](path)`). */
export function reviewItems(ticket: Ticket): { path: string; what: string }[] {
  if (ticket.review?.length) return ticket.review;
  const latest = ticket.notes?.at(-1)?.text ?? '';
  return [...latest.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)]
    .filter(([, , target]) => !/^[a-z][a-z0-9+.-]*:/i.test(target!) || target!.startsWith('file:'))
    .map(([, label, target]) => ({ path: target!.replace(/^file:\/\//, ''), what: label! }));
}

const reviewPath = (ctx: Context, path: string) => (isAbsolute(path) ? path : resolve(ctx.root, path));

/** Absolute paths of the files to review, for `review <id> --open`. */
export const reviewPaths = (ctx: Context, ticket: Ticket) => reviewItems(ticket).map(({ path }) => reviewPath(ctx, path));

/**
 * True when only the owner can move the ticket on, so an agent run would add nothing. Not when they have answered,
 * because a run acts on that, nor when nothing was built yet that they could approve.
 */
export function waitingOnOwner(ctx: Context, ticket: Ticket): boolean {
  const { status } = vocabulary(ctx.config);
  const untouched = (ticket.status === status.ready || ticket.status === status.backlog) && !builderRuns(ticket.agentUsage).length;
  return !ticket.answer && !untouched && onlyApprovalLeft(ticket);
}

/** What the owner has to do to unblock a ticket: files to open (clickable in most terminals) and the commands to run. */
export function renderReview(ctx: Context, ticket: Ticket, { styled = false } = {}): string {
  const items = reviewItems(ticket);
  const pending = approvalCriteria(ticket);
  if (!items.length && !pending.length) return `${ticket.id} is not waiting on owner approval.`;
  const p = painter(styled);
  const { tickets, run } = ctx.commands;
  const rows = items.map(({ path, what }, index) => {
    const abs = reviewPath(ctx, path);
    const shown = abs.startsWith(ctx.root) ? relative(ctx.root, abs) : abs;
    return `  ${p.dim(`${index + 1}.`)} ${p.file(shown, abs)}\n     ${p.dim(what)}`;
  });
  const command = (text: string, note: string) => `  ${p.command(text)}${' '.repeat(Math.max(2, 38 - text.length))}${p.dim(note)}`;
  const choose = ticket.status === vocabulary(ctx.config).status.needsHuman && asksChoice(ticket);
  return [
    `${p.bold(`${ticket.id} needs your ${choose ? 'choice' : 'approval'}`)} ${p.dim('·')} ${ticket.title}`,
    choose && ticket.question,
    pending.length && p.heading('Waiting on') + '\n' + pending.map((c) => `  ${p.paint('yellow', '○')} ${c.text}`).join('\n'),
    rows.length && p.heading('1. Check these files') + p.dim(styled ? '  (click a path, or run the first command below)' : '') + '\n' + rows.join('\n'),
    [
      p.heading('2. Then run'),
      command(`${tickets} review ${ticket.id} --open`, 'open every file above'),
      ...choose ? [
        command(`${tickets} answer ${ticket.id} "…"`, 'say which one, and anything to change'),
        command(`${run} ${ticket.id}`, 'resume with your answer'),
      ] : [
        command(`${tickets} approve ${ticket.id}`, 'approve: ticks the criterion'),
        command(`${run} --once`, 'resume: full check, then release'),
        command(`${tickets} changes ${ticket.id} "…"`, 'or ask for changes, then resume'),
      ],
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}
