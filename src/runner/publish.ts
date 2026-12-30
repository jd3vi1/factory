/** Commit the finished ticket on its branch, merge it into main, tag it and push. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { findExecutable } from '../init/system.ts';
import { hasRemote, mainRef } from '../git/branches.ts';
import { withReleaseLock } from '../lock/runner.ts';
import { logEntryFor, logSettings } from '../release/log.ts';
import { publish, type Command } from '../release/modes.ts';
import { noteMain } from '../release/moves.ts';
import { rememberPull } from '../release/pulls.ts';
import { releasesInRun } from '../release/when.ts';
import { painter, useColor } from '../style.ts';
import type { Ticket } from '../tickets/schema.ts';
import { approvalStands } from './approval.ts';
import { amendTicket, catchUpWithMain, reopenOnBranch, sendBack } from './behind.ts';
import { dropBeforeConflict } from './conflict.ts';
import { NeedsHuman } from './human.ts';
import { hearInterrupts } from './interrupted.ts';
import { releaseTag } from './branch.ts';
import { assertRefs } from './build.ts';
import { releaseGaps } from './gaps.ts';
import { gateNames, gateSummary, gateTicket } from './gate.ts';
import { currentVersion } from './prepare.ts';
import { protectedHits, protectedNote, restoreAllows } from './protected.ts';
import { removedTests, removedTestsNote } from './removed-tests.ts';
import { addNote } from '../tickets/store.ts';
import { reviewWork } from './review.ts';
import { setPhase } from './status.ts';
import { commitEditsBeforeMerge } from './sync.ts';
import { reload, type TicketRun } from './types.ts';

function subject(ctx: Context, run: TicketRun): string {
  return `${currentVersion(ctx) ?? run.ticket.id}: ${reload(ctx, run.ticket)!.title}`;
}

export function commitTicket(ctx: Context, run: TicketRun): void {
  assertRefs(ctx, run);
  restoreAllows(ctx, run.base.sha);
  const hits = protectedHits(ctx, { base: run.base.sha, file: run.ticket.file });
  if (hits.length) addNote(ctx, run.ticket, protectedNote(hits));
  ctx.git('add', '-A');
  // Read from the index, where a file moved by hand shows as a rename.
  const gone = removedTests(ctx, { base: run.base.sha });
  if (gone.length) {
    addNote(ctx, run.ticket, removedTestsNote(gone));
    ctx.git('add', '-A');
  }
  if (!releasesInRun(ctx.config)) keepBaseBoard(ctx, run.base.sha);
  ctx.git('commit', '--quiet', '-m', subject(ctx, run));
}

/** Branches that all regenerate the board would conflict on it; `factory release` writes it on main instead. */
export function keepBaseBoard(ctx: Context, base: string): void {
  const { board } = ctx.config.paths;
  ctx.git('reset', '--quiet', base, '--', board);
  if (ctx.git('ls-files', '--', board)) ctx.git('checkout', '--', board);
  else rmSync(join(ctx.root, board), { force: true });
}

/** A ticket closed already: publish its commit, or gate and commit one that was closed by hand. */
export async function commitClosedTicket(ctx: Context, run: TicketRun): Promise<void> {
  const dirty = ctx.git('status', '--porcelain');
  if (run.start !== run.base.sha) {
    if (dirty || ctx.git('show', '-s', '--format=%P%n%s', run.start) !== `${run.base.sha}\n${subject(ctx, run)}`) {
      throw new Error(`${run.branch} has changes outside the expected ticket commit. Review the branch before merging (git log ${ctx.config.git.main}..${run.branch}).`);
    }
    return;
  }
  const finished = reload(ctx, run.ticket)!;
  const gaps = releaseGaps(ctx, finished, run.base, false);
  if (gaps.length) throw new Error(`${finished.id}: ${gaps.join('; ')}.`);
  if (!dirty) throw new Error(`${finished.id} has no changes to commit.`);
  const outcome = gateTicket(ctx, run, finished, finished.version);
  await hearInterrupts();
  if (!outcome.ok) throw new Error(`${finished.id} failed the gate (${gateSummary(outcome)}).\n${outcome.excerpt}`);
  const asked = await reviewWork(ctx, run, gateLine(ctx, run), { sent: 0 });
  if (asked !== undefined) throw new Error(`${finished.id}: the reviewer asked for changes. Rerun with ${ctx.commands.run} ${finished.id} to give them to the agent.\n${asked}`);
  commitTicket(ctx, run);
}

/** gh in the project, when it is installed. */
function ghCommand(ctx: Context): Command | undefined {
  const found = findExecutable('gh', ctx.root, ctx.env);
  if (!found) return undefined;
  return (...args) => execFileSync(found, args, { cwd: ctx.root, env: ctx.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The ticket's own entry, for a pull request's description. */
function logEntry(ctx: Context, version: string | undefined, id: string): string | undefined {
  if (!releasesInRun(ctx.config)) {
    const text = reload(ctx, { id } as Ticket)?.logText;
    return text && `- Built: ${text.built}\n- Checked: ${text.checked}`;
  }
  const log = logSettings(ctx.config);
  if (!log || !existsSync(join(ctx.root, log.path))) return undefined;
  return logEntryFor(log, readFileSync(join(ctx.root, log.path), 'utf8'), version ?? id);
}

const gateLine = (ctx: Context, run: TicketRun) => `Passed: ${gateNames(ctx, run)}`;

/**
 * `conflict`: the branch conflicts with main and is with the agent again, so it has to be built and committed first.
 * Releases are one at a time, and a merge is always of a branch checked against the main it lands on. A review
 * the change has outgrown is done again outside the lock, so others are not held up by it.
 */
export async function publishTicket(ctx: Context, run: TicketRun, { inWorktree }: { inWorktree: boolean }): Promise<'published' | 'conflict'> {
  for (;;) {
    const unreviewed = await withReleaseLock(ctx, async () => {
      if (ctx.config.git.mode === 'merge') {
        commitEditsBeforeMerge(ctx);
        if (ctx.git('rev-parse', mainRef(ctx)) !== run.base.sha && catchUpWithMain(ctx, run)) return 'conflict' as const;
      }
      // The branch may just have been checked again on a newer main.
      await hearInterrupts();
      if (ctx.config.review.enabled && !approvalStands(ctx, run)) return true;
      await release(ctx, run, inWorktree);
      return false;
    }, () => setPhase(run, 'waiting for the release lock'));
    if (unreviewed === 'conflict') return 'conflict';
    if (!unreviewed) return 'published';
    await reviewAgain(ctx, run);
  }
}

/** Review the committed branch again. Anything but an approval leaves it unreleased, in progress on the branch. */
async function reviewAgain(ctx: Context, run: TicketRun): Promise<void> {
  ctx.log(painter(useColor()).dim(`\n${run.ticket.id} is not the change that was approved; reviewing it again.`));
  let asked: string | undefined;
  try {
    asked = await reviewWork(ctx, run, gateLine(ctx, run), { sent: 0 });
  } catch (error) {
    // A question for a person is committed with the branch by whoever sets it aside.
    if (error instanceof NeedsHuman) throw error;
    reopenOnBranch(ctx, run, (error as Error).message);
    throw error;
  }
  if (asked !== undefined) sendBack(ctx, run, asked);
  amendTicket(ctx, run);
}

async function release(ctx: Context, run: TicketRun, inWorktree: boolean): Promise<void> {
  const { git } = ctx;
  const { main: mainBranch, remote, push } = ctx.config.git;
  const ticket = reload(ctx, run.ticket)!;
  const version = currentVersion(ctx);
  const hits = protectedHits(ctx, { base: run.base.sha, file: ticket.file, head: run.branch });
  const gone = removedTests(ctx, { base: run.base.sha, head: run.branch });
  const notice = [hits.length ? protectedNote(hits) : '', gone.length ? removedTestsNote(gone) : ''].filter(Boolean).join('\n\n');
  let { mode } = ctx.config.git;
  const gh = ghCommand(ctx);
  // Merging by itself is what protection stops: offer a pull request if one can be opened, else leave the branch.
  if (hits.length && mode === 'merge') mode = push && gh && hasRemote(ctx) ? 'pr' : 'local';
  const tag = mode !== 'merge' || version === undefined ? undefined : releaseTag(ctx, version);
  setPhase(run, 'publishing');
  const result = await publish({
    mode, git, gh, branch: run.branch, mainBranch, remote, push, version, tag, ticket,
    // A batch worktree stays on its ticket branch, and main is usually checked out elsewhere.
    checkout: inWorktree ? 'stay' : 'switch',
    gateSummary: gateLine(ctx, run),
    logText: logEntry(ctx, version, ticket.id),
    ...notice && { notice },
  });
  if (result.merged) {
    noteMain(ctx);
    dropBeforeConflict(ctx, run.branch);
  }
  if (result.mode === 'pr') rememberPull(ctx, run.branch, result.url);
  ctx.log(painter(useColor()).ok(result.message));
  if (gone.length) ctx.log(painter(useColor()).fail(`${ticket.id}: ${removedTestsNote(gone)}`));
  if (hits.length) ctx.log(painter(useColor()).fail(`${ticket.id}: ${protectedNote(hits)}${ctx.config.git.mode === 'merge' ? ` A person must look and merge it (git switch ${mainBranch} && git merge --no-ff ${run.branch}).` : ''}`));
  // The finished branch waits for a person, so the next ticket starts from main.
  if (mode !== 'merge' && !inWorktree && git('branch', '--show-current') !== mainBranch) git('switch', '--quiet', mainBranch);
}
