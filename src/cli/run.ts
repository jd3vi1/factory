/** `factory run`: check the arguments, then hand the queue to the runner. */
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { getProvider } from '../providers/index.ts';
import { batchForEpic, runInWorktree, WORKTREE_ENV } from '../runner/batch.ts';
import { LaunchError, NothingToRun } from '../runner/errors.ts';
import { parseHandoff } from '../runner/handoff.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { assertRunnable, ignoredSettings } from '../runner/preflight.ts';
import { createReloader } from '../runner/reload.ts';
import { keepAwake } from '../runner/sleep.ts';
import { runQueue } from '../runner/run.ts';
import { painter, useColor } from '../style.ts';
import { isClosed } from '../tickets/queue.ts';
import { readTicket } from '../tickets/store.ts';

export type RunValues = {
  epic?: string; provider?: string; agent?: string; model?: string; effort?: string; retries?: string; handoff?: string;
  once?: boolean; rerun?: boolean; worktree?: boolean; wait?: boolean;
};

const ticketList = /^(?:[A-Za-z][A-Za-z0-9_-]*-)?\d+(?:,(?:[A-Za-z][A-Za-z0-9_-]*-)?\d+)*$/;

export async function runCommand(ctx: Context, args: string[], values: RunValues): Promise<void> {
  const p = painter(useColor());
  const [list, ...extra] = args;
  if (list !== undefined && (extra.length || !ticketList.test(list))) {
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

  assertRunnable(ctx);
  if (values.wait) ctx.config.agents.limits.wait = true;
  // A batch's inner runs are covered by the lock the outer one holds.
  const awake = ctx.config.runner.keepAwake && !inWorktree ? keepAwake({ env: ctx.env }) : undefined;
  if (awake) ctx.log(p.dim('Keeping the computer awake while this runs. Closing the lid still puts it to sleep.'));
  try {
    await runChosen(ctx, { list, ids, epic, rerun, retries, handoff, choice, once: values.once ?? false, worktree: values.worktree, inWorktree });
  } finally {
    awake?.release();
  }
}

type Chosen = {
  list?: string; ids: (string | undefined)[]; epic?: string; rerun: boolean; retries: number; handoff?: ReturnType<typeof parseHandoff>;
  choice: { provider?: string; model?: string; effort?: string }; once: boolean; worktree?: boolean; inWorktree: boolean;
};

async function runChosen(ctx: Context, { list, ids, epic, rerun, retries, handoff, choice, once, worktree, inWorktree }: Chosen): Promise<void> {
  const p = painter(useColor());
  for (const line of ignoredSettings(ctx)) ctx.log(p.warn(line));
  ensureIgnored(ctx, join(ctx.root, ctx.config.paths.runs));

  if (worktree) {
    const batch = list === undefined ? batchForEpic(ctx, epic!) : ids.map((id) => readTicket(ctx, id).id);
    if (!batch.length) ctx.log('No matching tickets in progress, ready, or in the backlog.');
    const problem = runInWorktree(ctx, batch, { choice, retries, rerun });
    if (problem) throw new Error(problem);
    return;
  }

  const session = { restartOnNewCode: createReloader(ctx), inWorktree };
  const stopped: string[] = [];
  for (const [index, ticketId] of ids.entries()) {
    if (ticketId !== undefined && ids.length > 1) {
      const ticket = readTicket(ctx, ticketId);
      if (isClosed(ctx, ticket)) { ctx.log(p.dim(`${ticket.id} is ${ticket.status}; skipped.`)); continue; }
      ctx.log(p.dim(`Ticket ${ticket.id} (${index + 1} of ${ids.length}).`));
    }
    try {
      await runQueue(ctx, { epic, rerun, retries, handoff, choice, ticketId, once: once || ticketId !== undefined }, session);
    } catch (error) {
      // One stuck ticket should not waste the rest of the list; a CLI that will not start would fail them all.
      if (error instanceof NothingToRun && ids.length > 1) { ctx.log(p.dim(error.message.replace('; there is nothing to run.', '; skipped.'))); continue; }
      if (ids.length < 2 || error instanceof LaunchError || ticketId === undefined) throw error;
      console.error(p.fail((error as Error).message));
      stopped.push(ticketId);
    }
  }
  if (stopped.length) throw new Error(`Stopped on ${stopped.join(', ')}; the other tickets in the list ran. Rerun the stopped ones after resolving their blockers.`);
}
