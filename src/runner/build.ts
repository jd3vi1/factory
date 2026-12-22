/** Get the ticket through the gate: ask the owner if only they are left, else run the agent, retrying once or more. */
import type { Context } from '../context.ts';
import { changedPaths, isTicketEdit } from '../git/branches.ts';
import { logSettings } from '../release/log.ts';
import { movedByRunner } from '../release/moves.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { approveTicket, clearChanges, renderReview, waitingOnOwner } from '../tickets/review.ts';
import { vocabulary } from '../tickets/schema.ts';
import { addNote, moveTicket } from '../tickets/store.ts';
import { recordUsage, runAttempt } from './attempt.ts';
import { LaunchError } from './errors.ts';
import { releaseGaps } from './gaps.ts';
import { gateRecord, gateSummary, gateTicket, quickCheckTicket } from './gate.ts';
import { limitHint } from './handoff.ts';
import { afterLimit, holdForLimit } from './limits.ts';
import { askOwner, confirmRerun } from './owner.ts';
import { reload, type TicketRun } from './types.ts';

const isCutOff = (failure: string) => /^(timed out after|stalled)/.test(failure);

/** The refs the runner relies on must not move while an agent works. */
export function assertRefs(ctx: Context, run: TicketRun): void {
  const { git } = ctx;
  const mainMoved = git('rev-parse', `refs/heads/${ctx.config.git.main}`) !== run.base.sha && !movedByRunner(ctx, run.base.sha);
  if (git('branch', '--show-current') !== run.branch || git('rev-parse', 'HEAD') !== run.start || mainMoved) {
    throw new Error(`Git refs changed while working on ${run.ticket.id}. Review the checkout (git log --all --oneline -5) before continuing.`);
  }
}

/** A ticket the agent closed by itself goes back to in progress. */
function reopen(ctx: Context, run: TicketRun): void {
  const { status } = vocabulary(ctx.config);
  const closed = reload(ctx, run.ticket);
  if (closed?.status !== status.done) return;
  moveTicket(ctx, closed, status.inProgress);
  writeBoard(ctx);
}

/** Whether the branch holds anything beyond the runner's own bookkeeping. */
function hasWork(ctx: Context, run: TicketRun): boolean {
  const log = logSettings(ctx.config);
  const own = new Set([ctx.config.version.source, log?.path, log?.archivePath]);
  const committed = ctx.git('diff', '--name-only', run.base.sha, 'HEAD').split('\n').filter(Boolean);
  const uncommitted = changedPaths(ctx.gitRaw('status', '--porcelain', '--untracked-files=all'));
  return [...committed, ...uncommitted].some((path) => !own.has(path) && !isTicketEdit(ctx, path));
}

/** Nothing for an agent to do while only the owner's approval is open: ask before spending a run. */
async function settleOwner(ctx: Context, run: TicketRun): Promise<void> {
  const p = painter(useColor());
  const ticket = reload(ctx, run.ticket)!;
  if (!waitingOnOwner(ticket)) return;
  const answer = await askOwner(ctx, ticket);
  if (answer === 'wait') {
    throw new Error(`${ticket.id} is waiting on your approval. Nothing was run. Resume with ${ctx.commands.run} --once after approving (${ctx.commands.tickets} approve ${ticket.id}), or ask for changes with ${ctx.commands.tickets} changes ${ticket.id} "<what to change>".`);
  }
  if (answer === 'approve') {
    approveTicket(ctx, ticket);
    ctx.log(p.ok(`${p.bold(ticket.id)} approved.`));
  }
  writeBoard(ctx);
}

/** Changes the owner asked for go to the agent first, with the instruction to hand the files back for review. */
function ownerChanges(ctx: Context, run: TicketRun): string | undefined {
  const ticket = reload(ctx, run.ticket)!;
  if (!ticket.changes) return undefined;
  clearChanges(ctx, ticket);
  ctx.log(painter(useColor()).dim(`\nChanges requested for ${ticket.id}; running the agent.`));
  return `The owner reviewed your work and asked for these changes:\n${ticket.changes}\nMake them, then record the files to check again with \`${ctx.commands.tickets} review ${ticket.id} add <path> <what to check>\`. Leave the owner-approval criterion unticked and return blocked for approval.`;
}

type BuildOptions = { version: string | undefined; feedback: string; retries: number; rerun: boolean };

/** Returns once the gate passed, with the ticket closed. Throws, leaving the work on the branch, when it cannot. */
export async function buildTicket(ctx: Context, run: TicketRun, options: BuildOptions): Promise<void> {
  try {
    await buildRounds(ctx, run, options);
  } catch (error) {
    // Something broke after the agent ran (moved refs, a check that could not start): the record must not stay open.
    if (run.open) recordUsage(ctx, run, run.ticket, 'Interrupted', run.open);
    throw error;
  }
}

async function buildRounds(ctx: Context, run: TicketRun, { version, feedback, retries, rerun }: BuildOptions): Promise<void> {
  const id = run.ticket.id;
  await settleOwner(ctx, run);
  feedback = ownerChanges(ctx, run) ?? feedback;

  // Everything is ticked, recorded and written: go straight to the gate. A failure then goes to the agent.
  const current = reload(ctx, run.ticket)!;
  if (!feedback && current.criteria.length && current.criteria.every(({ checked }) => checked)
    && !releaseGaps(ctx, current, run.base.version, true).length && hasWork(ctx, run)) {
    ctx.log(painter(useColor()).dim(`\nNo open work on ${id}; skipping the agent and running the gate.`));
    const outcome = gateTicket(ctx, run, current, version);
    if (outcome.ok) return;
    feedback = outcome.excerpt;
  }
  // A run that ended blocked, with no gate failure or owner change to act on, would meet the same blocker.
  if (!feedback && !rerun && reload(ctx, run.ticket)?.agentUsage?.at(-1)?.outcome === 'Blocked' && !(await confirmRerun(ctx, reload(ctx, run.ticket)!))) {
    throw new Error(`${id} is still blocked. No agent was run. Resolve the blocker, then rerun with ${ctx.commands.run} ${id} --rerun.`);
  }

  let takeover = run.takeover;
  for (let round = 0, waits = 0; ; round++) {
    const retry = round < retries;
    waits = await holdForLimit(ctx, run, waits);
    const attempt = await runAttempt(ctx, run, { version, feedback, takeover, round, retries });
    takeover = '';
    assertRefs(ctx, run);
    const { failure, result } = attempt;
    if (attempt.limit) {
      addNote(ctx, run.ticket, `The run stopped on a ${run.agent.provider.id} usage limit; the work so far is kept on ${run.branch}.`);
      reopen(ctx, run);
      recordUsage(ctx, run, run.ticket, 'Usage limit', attempt);
      waits = await afterLimit(ctx, run, attempt.limit, waits);
      feedback = [feedback, `Your previous run on ${id} stopped on a usage limit. Your edits are still in the working tree: start from \`git status\` and \`git diff\`.`].filter(Boolean).join('\n\n');
      round--; // A limit is not the agent's failure.
      continue;
    }
    // Stopped mid-work, by the time cap or for going quiet: its edits are still here, so another attempt can carry on.
    if (failure && isCutOff(failure)) {
      const stalled = failure.startsWith('stalled');
      const why = stalled ? 'went quiet and was stopped' : 'hit the time cap and was stopped';
      addNote(ctx, run.ticket, `The runner ${stalled ? 'stopped a stalled run' : 'stopped the run at its time cap'} (${failure}); the work so far is kept on ${run.branch}.`);
      recordUsage(ctx, run, run.ticket, stalled ? 'Stalled' : 'Timed out', attempt);
      if (!retry) throw new Error(`Stopped at ${id} (${failure}). Its work is kept on ${run.branch}; rerun from there with ${ctx.commands.run} to carry on.`);
      feedback = `Your previous run on ${id} ${why} (${failure}), possibly mid-command. Your edits are still in the working tree. Start from \`git status\` and \`git diff\`, check what the cut-off command completed, and run long checks with less work (focused files) and visible progress.`;
      ctx.log(painter(useColor()).fail(`${id} ${failure}; retrying with the work so far.`));
      continue;
    }
    if (failure || result?.status !== 'ready') {
      if (result?.handoff.trim()) addNote(ctx, run.ticket, result.handoff.slice(0, 700));
      reopen(ctx, run);
      recordUsage(ctx, run, run.ticket, !attempt.launched ? 'Did not start' : failure ? 'CLI failed' : result ? 'Blocked' : 'Missing result', attempt);
      const blocked = reload(ctx, run.ticket);
      if (blocked && !failure && (waitingOnOwner(blocked) || blocked.review?.length)) ctx.log(`\n${renderReview(ctx, blocked, { styled: useColor() })}\n`);
      throw new (attempt.launched ? Error : LaunchError)(`Stopped at ${id} (${failure ?? result?.handoff ?? 'missing agent result'}). Rerun from ${run.branch} with ${ctx.commands.run} after resolving the blocker.${limitHint(ctx, failure, run.agent.provider.id)}`);
    }

    const finished = reload(ctx, run.ticket);
    const gaps = releaseGaps(ctx, finished, run.base.version, true);
    if (gaps.length) {
      recordUsage(ctx, run, finished ?? run.ticket, 'Incomplete release', attempt);
      feedback = `The agent returned ready, but the runner cannot start the gate: ${gaps.join('; ')}.`;
      if (retry) { ctx.log(feedback); continue; }
      throw new Error(`${id}: ${feedback} Fix it on ${run.branch} and rerun with ${ctx.commands.run}.`);
    }
    if (!ctx.git('status', '--porcelain')) {
      recordUsage(ctx, run, finished!, 'Incomplete release', attempt);
      throw new Error(`${id} has no changes to commit.`);
    }

    const quick = quickCheckTicket(ctx, run);
    if (quick && !quick.ok) {
      recordUsage(ctx, run, finished!, 'Quick check failed', attempt, gateRecord(quick));
      if (!retry) throw new Error(`${id} failed the quick check (${gateSummary(quick)}). Rerun from ${run.branch} with ${ctx.commands.run} to retry.\n${quick.excerpt}`);
      feedback = quick.excerpt;
      ctx.log(`Retrying ${id} with the quick check failure.`);
      continue;
    }

    const outcome = gateTicket(ctx, run, finished!, version);
    if (outcome.ok) {
      recordUsage(ctx, run, finished!, 'Check passed', attempt, gateRecord(outcome));
      return;
    }
    const handoff = attempt.result?.handoff.trim();
    if (handoff) addNote(ctx, finished!, handoff.slice(0, 700));
    recordUsage(ctx, run, finished!, 'Check failed', attempt, gateRecord(outcome));
    if (!retry) throw new Error(`${id} failed the gate (${gateSummary(outcome)}). Rerun from ${run.branch} with ${ctx.commands.run} to retry.\n${outcome.excerpt}`);
    feedback = outcome.excerpt;
    ctx.log(`Retrying ${id} with the gate failure.`);
  }
}
