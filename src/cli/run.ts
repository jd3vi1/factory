/** `factory run`: check the arguments, then hand the queue to the runner. */
import { join } from 'node:path';
import { currentSession, limitsFrom, startSession } from '../budget/session.ts';
import type { Context } from '../context.ts';
import { mainRef } from '../git/branches.ts';
import { getProvider } from '../providers/index.ts';
import { batchForEpic, runInWorktree, WORKTREE_ENV } from '../runner/batch.ts';
import { LaunchError, NothingToRun } from '../runner/errors.ts';
import { parseHandoff } from '../runner/handoff.ts';
import { runParallel } from '../runner/parallel.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { assertRunnable } from '../runner/preflight.ts';
import { createReloader } from '../runner/reload.ts';
import { releasesInRun } from '../release/when.ts';
import { assertNoneLeft, leftOut, noteLimit, reportLimit, type Limited } from '../runner/limited.ts';
import { LimitError } from '../runner/limits.ts';
import { keepAwake } from '../runner/sleep.ts';
import { runQueue } from '../runner/run.ts';
import { painter, useColor } from '../style.ts';
import { runUnattended } from '../unattended/run.ts';
import { verifyMain } from '../verify-main/verify.ts';
import { isClosed } from '../tickets/queue.ts';
import { readTicket } from '../tickets/store.ts';

export type RunValues = {
  epic?: string; provider?: string; agent?: string; model?: string; effort?: string; retries?: string; handoff?: string;
  once?: boolean; rerun?: boolean; worktree?: boolean; parallel?: string; unattended?: boolean; budget?: string; wait?: boolean;
};

const ticketList = /^(?:[A-Za-z][A-Za-z0-9_-]*-)?\d+(?:,(?:[A-Za-z][A-Za-z0-9_-]*-)?\d+)*$/;

/** Resolves to the exit status. */
export async function runCommand(ctx: Context, args: string[], values: RunValues): Promise<number> {
  const p = painter(useColor());
  // `142 143`, `142,143` and `142, 143` all name the same tickets.
  const list = args.length ? args.flatMap((arg) => arg.split(',')).filter(Boolean).join(',') : undefined;
  if (list !== undefined && !ticketList.test(list)) {
    throw new Error(`Unknown argument “${args.join(' ')}”. Run ${ctx.commands.run} --help for the options.`);
  }
  const { agent, retries: retriesText, handoff: handoffText, epic, rerun = false } = values;
  if (agent && values.provider && agent !== values.provider) throw new Error('--agent is an alias of --provider; give one of them.');
  const provider = values.provider ?? agent;
  if (provider) getProvider(ctx.providers, provider);
  const retries = retriesText === undefined ? 1 : Number(retriesText);
  if (!Number.isInteger(retries) || retries < 0 || retries > 3) throw new Error('--retries must be a whole number from 0 to 3.');
  const handoff = handoffText ? parseHandoff(ctx.providers, handoffText) : undefined;
  const ids: (string | undefined)[] = list === undefined ? [undefined] : list.split(',');
  if (ids.length > 1 && handoff) throw new Error('--handoff targets one ticket. Name a single ticket to hand it off.');
  const choice = { provider, model: values.model, effort: values.effort };
  const inWorktree = ctx.env[WORKTREE_ENV] === '1';
  if (values.worktree) {
    if (handoff) throw new Error('--worktree cannot be combined with --handoff.');
    if (inWorktree) throw new Error('--worktree is already in effect for this run.');
    if (list === undefined && !epic) throw new Error(`--worktree runs a batch: name tickets (${ctx.commands.run} 141,142 --worktree) or an epic (--epic design --worktree).`);
  }

  const limit = values.parallel === undefined ? undefined : Number(values.parallel);
  if (limit !== undefined) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('--parallel must be a whole number from 1 to 32.');
    if (values.worktree || values.once) throw new Error('--parallel cannot be combined with --worktree or --once.');
    if (handoff && list === undefined) throw new Error(`--handoff with --parallel needs a ticket: ${ctx.commands.run} <id> --parallel 1 --handoff ${handoff.provider}`);
    if (inWorktree) throw new Error('--parallel is already in effect for this run.');
  }
  const budget = values.budget === undefined ? undefined : Number(values.budget);
  if (budget !== undefined && !(budget > 0)) throw new Error('--budget must be a number above 0, in the unit of budget.unit (usd unless configured).');
  if (values.unattended && (values.worktree || handoff || rerun || limit !== undefined)) throw new Error('--unattended runs each ticket in a worktree of its own and asks nothing; drop --worktree, --parallel, --handoff and --rerun.');

  assertRunnable(ctx);
  if (values.wait) ctx.config.agents.limits.wait = true;
  // A batch's inner runs are covered by the lock the outer one holds.
  const awake = ctx.config.runner.keepAwake && !inWorktree ? keepAwake({ env: ctx.env }) : undefined;
  if (awake) ctx.log(p.dim('Keeping the computer awake while this runs. Closing the lid still puts it to sleep.'));
  try {
    return await runChosen(ctx, { list, ids, epic, rerun, retries, handoff, choice, budget, unattended: values.unattended, once: values.once ?? false, worktree: values.worktree, inWorktree, limit });
  } catch (error) {
    // A run inside the batch worktree tells the outer one which agent is out.
    reportLimit(ctx.env, error);
    throw error;
  } finally {
    awake?.release();
  }
}

type Chosen = {
  list?: string; ids: (string | undefined)[]; epic?: string; rerun: boolean; retries: number; handoff?: ReturnType<typeof parseHandoff>;
  choice: { provider?: string; model?: string; effort?: string }; once: boolean; worktree?: boolean; inWorktree: boolean;
  budget?: number; unattended?: boolean; limit?: number;
};

async function runChosen(ctx: Context, { list, ids, epic, rerun, retries, handoff, choice, budget, unattended, once, worktree, inWorktree, limit }: Chosen): Promise<number> {
  const p = painter(useColor());
  ensureIgnored(ctx, join(ctx.root, ctx.config.paths.runs));

  // A child of a run that is already counting keeps to that run's session.
  const outer = currentSession(ctx);
  const limits = limitsFrom(ctx, budget);
  // A restarted runner keeps its session too, so what was spent is not forgotten.
  const counted = outer ? outer
    : unattended || limits.perRun !== undefined || limits.perTicket !== undefined ? startSession(ctx, limits) : undefined;

  if (unattended) {
    const named = list === undefined ? undefined : ids.map((id) => readTicket(ctx, id).id);
    return runUnattended(ctx, counted!, { ids: named, epic, choice, retries, once });
  }

  // The `afterRelease` checks run once, after everything, and only in the run a person started.
  // With `release.when: after-merge` a run releases nothing: `factory release` runs them.
  const before = ctx.config.afterRelease.length && releasesInRun(ctx.config) && !inWorktree && !outer ? ctx.git('rev-parse', mainRef(ctx)) : undefined;
  const checkReleases = () => {
    if (before === undefined || ctx.git('rev-parse', mainRef(ctx)) === before) return 0;
    return verifyMain(ctx).some(({ ok }) => !ok) ? 1 : 0;
  };

  if (limit !== undefined) {
    try {
      await runParallel(ctx, { limit, ids: list === undefined ? undefined : (ids as string[]), epic, choice, retries, rerun,
        handoff: handoff && { ...handoff, model: handoff.model ?? choice.model, effort: handoff.effort ?? choice.effort } });
    } catch (error) {
      checkReleases();
      throw error;
    }
    return checkReleases();
  }

  if (worktree) {
    const batch = list === undefined ? batchForEpic(ctx, epic!) : ids.map((id) => readTicket(ctx, id).id);
    if (!batch.length) ctx.log('No matching tickets in progress, ready, or in the backlog.');
    const limited: Limited = new Map();
    const problem = await runInWorktree(ctx, batch, { choice, retries, rerun, limited });
    const failed = checkReleases();
    if (problem) throw new Error(problem);
    assertNoneLeft(ctx, limited);
    return failed;
  }

  const session = { restartOnNewCode: createReloader(ctx), inWorktree };
  const stopped: string[] = [];
  const limited: Limited = new Map();
  for (const [index, ticketId] of ids.entries()) {
    if (ticketId !== undefined && ids.length > 1) {
      const ticket = readTicket(ctx, ticketId);
      if (isClosed(ctx, ticket)) { ctx.log(p.dim(`${ticket.id} is ${ticket.status}; skipped.`)); continue; }
      const left = leftOut(ctx, limited, ticket, choice);
      if (left) { ctx.log(p.dim(left)); continue; }
      ctx.log(p.dim(`Ticket ${ticket.id} (${index + 1} of ${ids.length}).`));
    }
    try {
      await runQueue(ctx, { epic, rerun, retries, handoff, choice, ticketId, once: once || ticketId !== undefined }, session);
    } catch (error) {
      // One stuck ticket should not waste the rest of the list; a CLI that will not start would fail them all.
      if (error instanceof NothingToRun && ids.length > 1) { ctx.log(p.dim(error.message.replace('; there is nothing to run.', '; skipped.'))); continue; }
      if (ids.length < 2 || error instanceof LaunchError || ticketId === undefined) throw error;
      console.error(p.fail((error as Error).message));
      if (error instanceof LimitError) noteLimit(limited, error, ticketId);
      else stopped.push(ticketId);
    }
  }
  const failed = checkReleases();
  if (stopped.length) throw new Error(`Stopped on ${stopped.join(', ')}; the other tickets in the list ran. Rerun the stopped ones after resolving their blockers.`);
  assertNoneLeft(ctx, limited);
  return failed;
}
