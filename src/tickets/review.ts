/** The owner's side of a ticket: approval criteria, files to look at, and requested changes. */
import { isAbsolute, relative, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { painter } from '../style.ts';
import { withBranchRecords, writeRecord } from './records.ts';
import type { Ticket } from './schema.ts';
import { today, updateTicket } from './store.ts';

const APPROVAL = /owner.*approv|approv.*owner/i;

/** Unticked criteria that wait on the owner rather than on code. */
export const approvalCriteria = (ticket: Ticket) => ticket.criteria.filter(({ checked, text }) => !checked && APPROVAL.test(text));

export function addReview(ctx: Context, ticket: Ticket, path: string, what: string): Ticket {
  return updateTicket(ctx, ticket.file, (current) => ({
    review: [...(current.review ?? []).filter((item) => item.path !== path), { path, what: what.trim() }],
  }));
}

/** Tick the owner-approval criteria, clear the review list and leave a note. Returns how many were ticked. */
export function approveTicket(ctx: Context, ticket: Ticket): number {
  // A run records its progress on its branch, so the approval has to land there too.
  const pending = approvalCriteria(withBranchRecords(ctx, [ticket])[0]!);
  if (!pending.length) throw new Error(`${ticket.id} has no owner-approval criterion waiting. See it with ${ctx.commands.tickets} show ${ticket.id}.`);
  writeRecord(ctx, ticket, (current) => ({
    criteria: current.criteria.map((c) => (!c.checked && APPROVAL.test(c.text) ? { ...c, checked: true } : c)),
    review: undefined,
    changes: undefined,
    notes: [...(current.notes ?? []), { date: today(), text: 'Owner approved.' }],
  }));
  return pending.length;
}

/** Record what the owner wants changed. The next run hands it to the agent instead of asking for approval again. */
export function requestChanges(ctx: Context, ticket: Ticket, changes: string): void {
  if (!changes.trim()) throw new Error(`Say what should change: ${ctx.commands.tickets} changes <id> "<what to change>"`);
  writeRecord(ctx, ticket, (current) => ({
    changes: changes.trim(),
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

/** True when every criterion still open is the owner's to approve and no changes were asked for, so an agent run would add nothing. */
export function waitingOnOwner(ticket: Ticket): boolean {
  if (ticket.changes) return false;
  const open = ticket.criteria.filter(({ checked }) => !checked);
  return open.length > 0 && open.length === approvalCriteria(ticket).length;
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
  return [
    `${p.bold(`${ticket.id} needs your approval`)} ${p.dim('·')} ${ticket.title}`,
    pending.length && p.heading('Waiting on') + '\n' + pending.map((c) => `  ${p.paint('yellow', '○')} ${c.text}`).join('\n'),
    rows.length && p.heading('1. Check these files') + p.dim(styled ? '  (click a path, or run the first command below)' : '') + '\n' + rows.join('\n'),
    [
      p.heading('2. Then run'),
      command(`${tickets} review ${ticket.id} --open`, 'open every file above'),
      command(`${tickets} approve ${ticket.id}`, 'approve: ticks the criterion'),
      command(`${run} --once`, 'resume: full check, then release'),
      command(`${tickets} changes ${ticket.id} "…"`, 'or ask for changes, then resume'),
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}
