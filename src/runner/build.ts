/** Get the ticket through the gate: ask the owner if only they are left, else run the agent, retrying once or more. */
import type { Context } from '../context.ts';
import { changedPaths, isTicketEdit } from '../git/branches.ts';
import { lockFilesFor } from '../release/lockFiles.ts';
import { logSettings } from '../release/log.ts';
import { movedByRunner } from '../release/moves.ts';
import { painter, useColor } from '../style.ts';
import { builderRuns } from '../usage/usage.ts';
import { writeBoard } from '../tickets/board.ts';
import { approveTicket, clearChanges, renderReview, waitingOnOwner } from '../tickets/review.ts';
import { vocabulary } from '../tickets/schema.ts';
import { addNote, moveTicket } from '../tickets/store.ts';
import { askHuman } from './human.ts';
import { reviewWork, type Rounds } from './review.ts';
import { recordUsage, runAttempt, type AgentRun } from './attempt.ts';
import { LaunchError } from './errors.ts';
import { releaseGaps } from './gaps.ts';
import { gateRecord, gateSummary, gateTicket, quickCheckTicket } from './gate.ts';
import type { GateResult } from '../gate/types.ts';
import { limitHint } from './handoff.ts';
import { afterLimit, holdForLimit } from './limits.ts';
import { askOwner, confirmRerun } from './owner.ts';
import { reload, type TicketRun } from './types.ts';

const isCutOff = (failure: string) => /^(timed out after|stalled)/.test(failure);

/** It ended with nothing done: no result, no command and no output. */
const failedToStart = ({ failure, result, commands, tokens }: AgentRun) =>
  !!failure && !isCutOff(failure) && !result && !commands && !tokens?.output;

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
  const own = new Set([ctx.config.version.source, ...lockFilesFor(ctx.config.version.source), log?.path, log?.archivePath]);
  const committed = ctx.git('diff', '--name-only', run.base.sha, 'HEAD').split('\n').filter(Boolean);
  const uncommitted = changedPaths(ctx.gitRaw('status', '--porcelain', '--untracked-files=all'));
  return [...committed, ...uncommitted].some((path) => !own.has(path) && !isTicketEdit(ctx, path));
}

const gatePassed = (ctx: Context, gate: GateResult) =>
  `Passed: ${ctx.config.gate.map(({ name }) => name).join(', ')} (${gate.seconds}s)`;

/**
 * When approval is all that is open, run the gate (and review) first so approving is the last step. Undefined
 * when there is nothing to check yet: something else is open, or nothing was built.
 */
async function checkBeforeApproval(
  ctx: Context, run: TicketRun, version: string | undefined, rounds: Rounds,
  /** Settles the builder's record, before any review runs. */
  record: (gate: GateResult) => void = () => {},
): Promise<{ gate: GateResult; feedback?: string } | undefined> {
  const ticket = reload(ctx, run.ticket)!;
  if (!waitingOnOwner(ticket) || !hasWork(ctx, run) || releaseGaps(ctx, ticket, run.base, false).length) return undefined;
  const outcome = gateTicket(ctx, run, ticket, version);
  record(outcome);
  if (outcome.ok) {
    moveTicket(ctx, ticket, vocabulary(ctx.config).status.inProgress);
    writeBoard(ctx);
    return { gate: outcome, feedback: await reviewWork(ctx, run, gatePassed(ctx, outcome), rounds) };
  }
  return { gate: outcome, feedback: outcome.excerpt };
}

/**
 * Nothing for an agent to do while only the owner's approval is open: ask before spending a run. Returns a gate
 * failure for the agent, or `approved` when the gate passed and the owner approved, so only closing is left.
 */
async function settleOwner(ctx: Context, run: TicketRun, version: string | undefined, rounds: Rounds): Promise<{ feedback?: string; approved?: boolean }> {
  const p = painter(useColor());
  if (!waitingOnOwner(reload(ctx, run.ticket)!)) return {};
  const checked = await checkBeforeApproval(ctx, run, version, rounds);
  if (checked?.feedback) return { feedback: checked.feedback };
  const ticket = reload(ctx, run.ticket)!;
  const answer = await askOwner(ctx, ticket);
  if (answer === 'wait') {
    throw new Error(`${ticket.id} is waiting on your approval. Nothing was run. Resume with ${ctx.commands.run} --once after approving (${ctx.commands.tickets} approve ${ticket.id}), or ask for changes with ${ctx.commands.tickets} changes ${ticket.id} "<what to change>".`);
  }
  if (answer === 'approve') {
    approveTicket(ctx, ticket);
    ctx.log(p.ok(`${p.bold(ticket.id)} approved.`));
  }
  writeBoard(ctx);
  return { approved: answer === 'approve' && checked !== undefined };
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
  const { status } = vocabulary(ctx.config);
  const rounds: Rounds = { sent: 0 };
  const owner = await settleOwner(ctx, run, version, rounds);
  if (owner.approved) {
    moveTicket(ctx, reload(ctx, run.ticket)!, status.done, version);
    writeBoard(ctx);
    return;
  }
  feedback = ownerChanges(ctx, run) ?? owner.feedback ?? feedback;

  // Everything is ticked, recorded and written: go straight to the gate. A failure then goes to the agent.
  const current = reload(ctx, run.ticket)!;
  if (!feedback && current.criteria.length && current.criteria.every(({ checked }) => checked)
    && !releaseGaps(ctx, current, run.base, true).length && hasWork(ctx, run)) {
    ctx.log(painter(useColor()).dim(`\nNo open work on ${id}; skipping the agent and running the gate.`));
    const outcome = gateTicket(ctx, run, current, version);
    const sent = outcome.ok ? await reviewWork(ctx, run, gatePassed(ctx, outcome), rounds) : outcome.excerpt;
    if (sent === undefined) return;
    feedback = sent;
  }
  // A run that ended blocked, with no gate failure or owner change to act on, would meet the same blocker.
  if (!feedback && !rerun && !current.answer && builderRuns(current.agentUsage).at(-1)?.outcome === 'Blocked' && !(await confirmRerun(ctx, reload(ctx, run.ticket)!))) {
    throw new Error(`${id} is still blocked. No agent was run. Resolve the blocker, then rerun with ${ctx.commands.run} ${id} --rerun.`);
  }

  let takeover = run.takeover;
  const { quickCheck, quickCheckRetries } = ctx.config;
  const quickBudget = quickCheck.length ? quickCheckRetries : 0;
  const keepSession = retries > 0 || quickBudget > 0 || (ctx.config.review.enabled && ctx.config.review.maxRounds > 0);
  let retried = 0;
  let quickRetried = 0;
  /** The last run's session, continued when the checks on its work fail. */
  let session: string | undefined;
  for (let waits = 0; ; ) {
    const retry = retried < retries;
    waits = await holdForLimit(ctx, run, waits);
    const attempted = { version, takeover, round: retried + quickRetried, retries: retries + quickBudget, keepSession };
    const resume = run.agent.provider.resumes ? session : undefined;
    let attempt = await runAttempt(ctx, run, { ...attempted, feedback, resume });
    // A session that cannot be picked up again costs nothing: start over with the whole prompt.
    if (resume && failedToStart(attempt)) {
      recordUsage(ctx, run, run.ticket, 'Did not start', attempt);
      ctx.log(`Could not resume the session (${attempt.failure}); starting a new one.`);
      attempt = await runAttempt(ctx, run, { ...attempted, feedback });
    }
    takeover = '';
    session = undefined;
    assertRefs(ctx, run);
    const { failure, result } = attempt;
    if (attempt.limit) {
      addNote(ctx, run.ticket, `The run stopped on a ${run.agent.provider.id} usage limit; the work so far is kept on ${run.branch}.`);
      // What it wrote on its way out is what the next agent starts from.
      if (result?.handoff.trim()) addNote(ctx, run.ticket, result.handoff.trim().slice(0, 3000));
      reopen(ctx, run);
      recordUsage(ctx, run, run.ticket, 'Usage limit', attempt);
      waits = await afterLimit(ctx, run, attempt.limit, waits);
      feedback = [feedback, `Your previous run on ${id} stopped on a usage limit. Your edits are still in the working tree: start from \`git status\` and \`git diff\`.`].filter(Boolean).join('\n\n');
      // A limit is not the agent's failure, so no retry is counted.
      continue;
    }
    // Stopped mid-work, by the time cap or for going quiet: its edits are still here, so another attempt can carry on.
    if (failure && isCutOff(failure)) {
      const stalled = failure.startsWith('stalled');
      const why = stalled ? 'went quiet and was stopped' : 'hit the time cap and was stopped';
      addNote(ctx, run.ticket, `The runner ${stalled ? 'stopped a stalled run' : 'stopped the run at its time cap'} (${failure}); the work so far is kept on ${run.branch}.`);
      recordUsage(ctx, run, run.ticket, stalled ? 'Stalled' : 'Timed out', attempt);
      if (!retry) throw new Error(`Stopped at ${id} (${failure}). Its work is kept on ${run.branch}; rerun from there with ${ctx.commands.run} to carry on.`);
      retried++;
      feedback = `Your previous run on ${id} ${why} (${failure}), possibly mid-command. Your edits are still in the working tree. Start from \`git status\` and \`git diff\`, check what the cut-off command completed, and run long checks with less work (focused files) and visible progress.`;
      ctx.log(painter(useColor()).fail(`${id} ${failure}; retrying with the work so far.`));
      continue;
    }
    // Blocked on the owner's approval alone: the gate runs now, and its failure is the agent's to fix.
    const approval = !failure && result?.status === 'blocked' && !result.question
      ? await checkBeforeApproval(ctx, run, version, rounds, (gate) => recordUsage(ctx, run, run.ticket, gate.ok ? 'Blocked' : 'Check failed', attempt, gateRecord(gate)))
      : undefined;
    if (approval?.feedback !== undefined) {
      const { gate } = approval;
      if (!gate.ok) {
        if (!retry) throw new Error(`${id} failed the gate (${gateSummary(gate)}). Rerun from ${run.branch} with ${ctx.commands.run} to retry.\n${gate.excerpt}`);
        retried++;
      }
      feedback = approval.feedback;
      session = attempt.sessionId;
      ctx.log(`Retrying ${id}: ${gate.ok ? 'the reviewer asked for changes' : 'gate failure'}.`);
      continue;
    }
    if (failure || result?.status !== 'ready') {
      if (result?.handoff.trim()) addNote(ctx, run.ticket, result.handoff.slice(0, 700));
      reopen(ctx, run);
      recordUsage(ctx, run, run.ticket, !attempt.launched ? 'Did not start' : failure ? 'CLI failed' : result ? 'Blocked' : 'Missing result', attempt);
      // A question goes to a person, and the queue goes on. Without one the run stops, as before.
      if (!failure && result?.status === 'blocked') askHuman(ctx, run, result.question);
      const blocked = reload(ctx, run.ticket);
      if (blocked && !failure && (waitingOnOwner(blocked) || blocked.review?.length)) ctx.log(`\n${renderReview(ctx, blocked, { styled: useColor() })}\n`);
      throw new (attempt.launched ? Error : LaunchError)(`Stopped at ${id} (${failure ?? result?.handoff ?? 'missing agent result'}). Rerun from ${run.branch} with ${ctx.commands.run} after resolving the blocker.${limitHint(ctx, failure, run.agent.provider.id)}`);
    }

    const finished = reload(ctx, run.ticket);
    const gaps = releaseGaps(ctx, finished, run.base, true);
    if (gaps.length) {
      recordUsage(ctx, run, finished ?? run.ticket, 'Incomplete release', attempt);
      feedback = `The agent returned ready, but the runner cannot start the gate: ${gaps.join('; ')}.`;
      if (retry) { ctx.log(feedback); session = attempt.sessionId; retried++; continue; }
      throw new Error(`${id}: ${feedback} Fix it on ${run.branch} and rerun with ${ctx.commands.run}.`);
    }
    if (!ctx.git('status', '--porcelain')) {
      recordUsage(ctx, run, finished!, 'Incomplete release', attempt);
      throw new Error(`${id} has no changes to commit.`);
    }

    const quick = quickCheckTicket(ctx, run);
    if (quick && !quick.ok) {
      recordUsage(ctx, run, finished!, 'Quick check failed', attempt, gateRecord(quick));
      if (quickRetried >= quickBudget) throw new Error(`${id} failed the quick check (${gateSummary(quick)}). Rerun from ${run.branch} with ${ctx.commands.run} to retry.\n${quick.excerpt}`);
      feedback = quick.excerpt;
      session = attempt.sessionId;
      quickRetried++;
      ctx.log(`Retrying ${id} with the quick check failure.`);
      continue;
    }

    const outcome = gateTicket(ctx, run, finished!, version);
    if (outcome.ok) {
      recordUsage(ctx, run, finished!, 'Check passed', attempt, gateRecord(outcome));
      const asked = await reviewWork(ctx, run, gatePassed(ctx, outcome), rounds);
      if (asked === undefined) return;
      // Review rounds have their own limit (review.maxRounds), so they leave --retries alone.
      feedback = asked;
      session = attempt.sessionId;
      continue;
    }
    const handoff = attempt.result?.handoff.trim();
    if (handoff) addNote(ctx, finished!, handoff.slice(0, 700));
    recordUsage(ctx, run, finished!, 'Check failed', attempt, gateRecord(outcome));
    if (!retry) throw new Error(`${id} failed the gate (${gateSummary(outcome)}). Rerun from ${run.branch} with ${ctx.commands.run} to retry.\n${outcome.excerpt}`);
    feedback = outcome.excerpt;
    session = attempt.sessionId;
    retried++;
    ctx.log(`Retrying ${id} with the gate failure.`);
  }
}
