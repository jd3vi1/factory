/**
 * Main moved while the ticket was built (another run released first). Its gate checked an older main, so the
 * branch is rebased and checked again before it is merged. A conflict or a failure sends it back to its branch.
 */
import type { Context } from '../context.ts';
import { isTicketEdit } from '../git/branches.ts';
import { rebaseOntoMain } from '../git/rebase.ts';
import { releasesInRun } from '../release/when.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary } from '../tickets/schema.ts';
import { addNote, moveTicket } from '../tickets/store.ts';
import { readBase } from './branch.ts';
import { giveConflict } from './conflict.ts';
import { criteriaChanges } from './gaps.ts';
import { gateSummary, gateTicket } from './gate.ts';
import { currentVersion } from './prepare.ts';
import { keepBaseBoard } from './publish.ts';
import { setPhase } from './status.ts';
import { reload, type TicketRun } from './types.ts';

/** Commit whatever this step changed, so the branch holds all of it. */
function commit(ctx: Context, run: TicketRun, args: string[]): void {
  ctx.git('add', '-A');
  if (!releasesInRun(ctx.config)) keepBaseBoard(ctx, run.base.sha);
  if (ctx.git('diff', '--cached', '--name-only')) ctx.git('commit', '--quiet', ...args);
}

/** Put the ticket back in progress and commit that on its branch, so a rerun builds instead of releasing. */
export function reopenOnBranch(ctx: Context, run: TicketRun, why: string): void {
  const { status } = vocabulary(ctx.config);
  const ticket = reload(ctx, run.ticket)!;
  addNote(ctx, ticket, why.split('\n').join(' ').slice(0, 700));
  moveTicket(ctx, ticket, status.inProgress);
  writeBoard(ctx);
  // Not with keepBaseBoard: the branch may still sit on the older main.
  ctx.git('add', '-A');
  ctx.git('commit', '--quiet', '-m', `${ticket.id}: back to ${status.inProgress}, not released`);
}

export function sendBack(ctx: Context, run: TicketRun, why: string): never {
  reopenOnBranch(ctx, run, why);
  const { id } = run.ticket;
  throw new Error(`${id} was not released: ${why}\nIt is back in progress on ${run.branch}. Fix it there, then run ${ctx.commands.run} from that branch.`);
}

/** Commit what a step after the ticket's commit changed, folded into that commit where there is one. */
export function amendTicket(ctx: Context, run: TicketRun): void {
  const subject = `${currentVersion(ctx) ?? run.ticket.id}: ${reload(ctx, run.ticket)!.title}`;
  // Folded into the ticket's own commit when the rebase left one on top of main.
  commit(ctx, run, ctx.git('rev-parse', 'HEAD') === run.base.sha ? ['-m', subject] : ['--amend', '--allow-empty', '-m', subject]);
}

/** Main moved by ticket edits alone, so the code the gate checked is the same. */
const onlyTickets = (ctx: Context, from: string, to: string) =>
  ctx.git('diff', '--name-only', '--no-renames', from, to).split('\n').filter(Boolean).every((path) => isTicketEdit(ctx, path));

/** Returns true when the ticket has to be built again: its conflicts are now in the checkout. */
export function catchUpWithMain(ctx: Context, run: TicketRun): boolean {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const p = painter(useColor());
  const main = git('rev-parse', `refs/heads/${mainBranch}`);
  const same = !ctx.config.release.gateAfterTicketEdits && onlyTickets(ctx, run.base.sha, main);
  ctx.log(p.dim(`${mainBranch} moved while ${run.ticket.id} was built; rebasing ${run.branch}${same ? '. Only tickets changed there, so the gate result stands.' : ' and running the gate again.'}`));
  setPhase(run, 'rebasing');
  const rounds = run.conflictRounds ?? 0;
  const rebased = rebaseOntoMain(ctx, run.branch, main, { leaveConflicts: rounds < ctx.config.git.conflictRounds });
  if (rebased.action === 'stop') sendBack(ctx, run, rebased.message);
  run.base = readBase(ctx);
  if (rebased.conflicts) {
    run.conflictRounds = rounds + 1;
    run.start = git('rev-parse', 'HEAD');
    run.takeover = '';
    run.ticket = giveConflict(ctx, { ticket: reload(ctx, run.ticket)!, branch: run.branch, paths: rebased.conflicts, failure: run.files.failure });
    return true;
  }
  const ticket = reload(ctx, run.ticket)!;
  const version = currentVersion(ctx);
  const outcome = same ? undefined : gateTicket(ctx, run, ticket, version);
  if (outcome && !outcome.ok) {
    addNote(ctx, ticket, `The gate failed after rebasing onto the newer ${mainBranch}: ${gateSummary(outcome)}`);
    writeBoard(ctx);
    commit(ctx, run, ['-m', `${ticket.id}: gate failed on the newer ${mainBranch}`]);
    throw new Error(`${ticket.id} failed the gate on the newer ${mainBranch} (${gateSummary(outcome)}) and was not released. Run ${ctx.commands.run} from ${run.branch} to fix it.\n${outcome.excerpt}`);
  }
  // The newer main may have other criteria for this ticket than the ones it was built against.
  const changed = criteriaChanges(ctx, reload(ctx, run.ticket)!, run.base.sha);
  if (changed) sendBack(ctx, run, changed);
  amendTicket(ctx, run);
  return false;
}
