/**
 * The design station: what an agent is told on a ticket that only draws, and the check that replaces the gate for it.
 * The gate can be left out because nothing outside the design's folder may change.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { runGate } from '../gate/run.ts';
import type { GateResult } from '../gate/types.ts';
import type { GateProgress } from '../gate/progress.ts';
import { isTicketEdit } from '../git/branches.ts';
import { lockFilesFor } from '../release/lockFiles.ts';
import { logSettings } from '../release/log.ts';
import { forDesign } from '../tickets/design.ts';
import { approvalCriteria } from '../tickets/review.ts';
import type { Ticket } from '../tickets/schema.ts';
import { updateTicket } from '../tickets/store.ts';
import { mainTicket } from './protected.ts';
import { reload, type TicketRun } from './types.ts';

const PICTURE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const PAGE = /\.html?$/i;

/** The folder this run draws into. Read from main, so an agent cannot turn its ticket into one that skips the gate. */
export const designFolder = (ctx: Context, run: TicketRun): string | undefined => mainTicket(ctx, run.base.sha, run.ticket.file)?.design;

/** What the branch changes beyond the runner's own bookkeeping. */
export function workPaths(ctx: Context, run: TicketRun): string[] {
  const log = logSettings(ctx.config);
  const own = new Set([ctx.config.version.source, ...lockFilesFor(ctx.config.version.source), log?.path, log?.archivePath]);
  // With -z, Git writes names with spaces or accents as they are, without quotes.
  const committed = ctx.gitRaw('diff', '--name-only', '-z', run.base.sha, 'HEAD').split('\0').filter(Boolean);
  const uncommitted: string[] = [];
  const entries = ctx.gitRaw('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean);
  for (let i = 0; i < entries.length; i++) {
    uncommitted.push(entries[i]!.slice(3));
    // A rename or copy is followed by where it came from.
    if (/^[RC]|^.[RC]/.test(entries[i]!)) i++;
  }
  return [...new Set([...committed, ...uncommitted])].filter((path) => !own.has(path) && !isTicketEdit(ctx, path));
}

/** What a person looks at: the pictures, or the pages when there are none. */
function views(ctx: Context, folder: string): string[] {
  const dir = join(ctx.root, folder);
  const files = existsSync(dir) ? readdirSync(dir).sort() : [];
  const pictures = files.filter((file) => PICTURE.test(file));
  return (pictures.length ? pictures : files.filter((file) => PAGE.test(file))).map((file) => `${folder}${file}`);
}

/** The project's `designs.check` steps, then what holds in any project. Lists the drawing for the owner once it passes. */
export function checkDesign(ctx: Context, run: TicketRun, folder: string, onStep?: (progress: GateProgress) => void): GateResult {
  const steps = (ctx.config.designs?.check ?? []).map((step) => ({ name: step.name, run: step.run.map((word) => forDesign(word, folder)) as [string, ...string[]] }));
  const result = runGate(ctx, run.files.log, steps, 'design check', undefined, onStep);
  if (!result.ok) return result;
  const outside = workPaths(ctx, run).filter((path) => !path.startsWith(folder));
  const seen = views(ctx, folder);
  const problem = outside.length
    ? `This ticket only draws: nothing outside ${folder} may change. Put these back as they are on ${ctx.config.git.main}, or move them into ${folder}: ${outside.join(', ')}`
    : !seen.length && `There is nothing to look at: ${folder} needs an .html page or a picture of each screen, directly in that folder.`;
  if (problem) {
    ctx.log(problem);
    const { seconds, steps: timed, load, sleptSeconds } = result;
    return { ok: false, seconds, steps: timed, load, ...sleptSeconds !== undefined && { sleptSeconds }, step: 'design', command: 'design check', failures: [], excerpt: problem };
  }
  if (approvalCriteria(reload(ctx, run.ticket)!).length) {
    updateTicket(ctx, run.ticket.file, () => ({ review: seen.map((path) => ({ path, what: 'Is this the design to build?' })) }));
  }
  return result;
}

/** Approving is a person's: put back an approval the agent ticked itself. */
export function keepApproval(ctx: Context, ticket: Ticket, before: Ticket): void {
  const open = new Set(approvalCriteria(before).map(({ text }) => text));
  if (!ticket.criteria.some(({ checked, text }) => checked && open.has(text))) return;
  updateTicket(ctx, ticket.file, (data) => ({ criteria: data.criteria.map((one) => (open.has(one.text) ? { ...one, checked: false } : one)) }));
}

/** In place of the project's rules, which are about building. */
export function designRules(ctx: Context, ticket: Ticket): string[] {
  const { paths, commands, designs, git } = ctx.config;
  const folder = ticket.design!;
  const home = designs?.folder;
  return [
    `You are working on ticket ${ticket.id}: a design, not a build. Draw the screens it asks for so that a person can look at them and approve, and another agent can build from them later. Change only files in ${folder}. A change anywhere else fails the check: report what you find there in your handoff instead.`,
    `First learn how this product looks: read ${paths.guide} for the project's own rules on design, the entries under Start here, and the styles, tokens and components of the screens you are drawing. Use the same type, colours, spacing and controls. ${home ? `If ${home}/README.md exists, it says how designs are kept here: follow its file format. The folders beside yours are earlier designs to be consistent with. ` : ''}Where a guide tells you to use a skill, a canvas or a signed-in site, write the same files by hand instead.`,
    `Otherwise make one self-contained .html page for each screen and state, at its real size, named after what it shows. Put styles inline so that exact values can be read from it, use realistic content, and keep every asset inside ${folder}. Draw phone and desktop when the ticket names both, and the empty, long and failing states that would change the layout.`,
    `Put a picture (.png) of each page beside it, with the same name, because pictures are what the owner sees first.${designs?.check.length ? ` The runner makes them after you with: ${designs.check.map(({ run }) => `\`${run.map((word) => forDesign(word, folder)).join(' ')}\``).join(', ')}. Run it yourself too, to see your work.` : ''}${designs ? ` The project's own way to export a design: \`${forDesign(designs.command, folder)}\`.` : ''} If no browser can run here, leave the pages and say so. Look at each picture and fix what overlaps, is cut off or is hard to read.`,
    `Write ${folder}README.md: what each file shows, the choices you made and why, and what the owner still has to decide.`,
    `The runner owns ticket status, Git, the version and the release: don't commit, branch, push or move the ticket. If it opened a log entry, replace that entry's TODO lines. Tick a criterion only after you have checked it, and never the owner's approval: that stays open. You need not list files with ${commands.tickets} review; the runner does. Compared with ${git.main}, only ${folder} and that bookkeeping should differ.`,
    'When it can be looked at, return blocked without a question, and with a handoff that says what you drew and what to look at first. Ask a question only when you cannot draw anything without the answer.',
  ];
}
