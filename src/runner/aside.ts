/**
 * A station that only reads (review, plan) gets its own agent session in a throwaway copy of the checkout, so
 * nothing it changes reaches the person's files. Otherwise it is launched like a builder's run: held back on a
 * full usage window, paid for from the budget, and on the ticket as `Running` from launch to the end.
 */
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Context } from '../context.ts';
import { hold, SESSION_ENV } from '../budget/session.ts';
import { withSnapshotWorktree } from '../git/snapshot.ts';
import { recordedRoute, type Agent } from '../providers/index.ts';
import { movedByRunner } from '../release/moves.ts';
import { estimateCost, type RunOutput } from '../providers/types.ts';
import type { AgentAttempt } from '../usage/usage.ts';
import { TIMES_ENV } from '../times.ts';
import { recordUsage, type AgentRun } from './attempt.ts';
import { afterLimit, holdForLimit, rememberLimits } from './limits.ts';
import { guardRecord, INTERRUPTED, RUNNING, writeRecord } from './record.ts';
import { doing, heartbeat, startStatus } from './status.ts';
import { reload, type TicketRun } from './types.ts';

export type Station = { role: 'review' | 'plan'; prompt: string; schema: object };

/**
 * The refs this run relies on. Other runs move their own branches meanwhile, so only these are watched, and
 * main may move when the runner moved it.
 */
function watchRefs(ctx: Context): () => boolean {
  const main = `refs/heads/${ctx.config.git.main}`;
  const at = () => [ctx.git('branch', '--show-current'), ctx.git('rev-parse', 'HEAD'), ctx.git('rev-parse', main)] as const;
  const [branch, head, base] = at();
  return () => {
    const [now, tip, moved] = at();
    // With main checked out, HEAD follows it.
    const headKept = tip === head || (now === ctx.config.git.main && tip === moved);
    return now === branch && headKept && (moved === base || movedByRunner(ctx, base));
  };
}

/** One session of `agent` in `cwd`. The caller settles its record with `recordUsage`. */
async function session(ctx: Context, run: TicketRun, agent: Agent, cwd: string, { role, prompt, schema }: Station): Promise<AgentRun> {
  const { provider, model, effort } = agent;
  const ticket = reload(ctx, run.ticket)!;
  const name = `${role}-${(ticket.agentUsage?.length ?? 0) + 1}`;
  const schemaPath = join(run.files.logDir, `${name}.schema.json`);
  writeFileSync(schemaPath, JSON.stringify(schema));
  const tracePath = join(run.files.logDir, `${name}.jsonl`);
  const { maxMinutes, idleMinutes, codexClientName, claude: claudeOptions } = ctx.config.agents;
  const budget = hold(ctx, ticket.id, { provider: provider.id, model: model.id, effort });
  startStatus(ctx, run, role);
  const started = Date.now();
  const launch = { started, promptBytes: Buffer.byteLength(prompt), trace: relative(ctx.root, tracePath), criteria: ticket.criteria.length };
  const open: AgentAttempt = {
    startedAt: new Date(started).toISOString(), provider: provider.id, agent: provider.name, model: model.id, effort, role,
    ...recordedRoute(provider) && { route: recordedRoute(provider) },
    outcome: RUNNING, seconds: 0, promptBytes: launch.promptBytes, criteria: launch.criteria, trace: launch.trace, tokens: null, cost: null, pid: process.pid,
  };
  writeRecord(ctx, ticket.file, open);
  let sleptMs = 0;
  const awake = (slept: number) => Math.max(0, Math.round((Date.now() - started) / 1000) - slept);
  const stopped = (stopReason: 'interrupted' | 'cli-error') => writeRecord(ctx, ticket.file, {
    ...open, pid: undefined, outcome: INTERRUPTED, stopReason, partial: true, seconds: awake(Math.round(sleptMs / 1000)),
  });
  const release = guardRecord(ctx, () => stopped('interrupted'));
  const refsKept = watchRefs(ctx);
  let output: RunOutput;
  try {
    output = await provider.run({
      cwd, prompt, model, effort, schemaPath, tracePath, timeoutMs: maxMinutes * 60_000, idleMs: idleMinutes * 60_000,
      claudeTools: ['Bash', 'Read'], claudeOptions, codexClientName,
      opencode: { maxRetryWaitMs: ctx.config.agents.opencode.maxRetryWaitMinutes * 60_000 },
      env: { ...ctx.env, FACTORY_RUN: '1', [SESSION_ENV]: undefined, FACTORY_UNATTENDED: undefined, [TIMES_ENV]: undefined },
      onHeartbeat: (beat) => { sleptMs = beat.sleptMs ?? sleptMs; heartbeat(run, beat.lastOutputAt); },
      onActivity: (activity) => doing(run, activity),
    });
  } catch (error) {
    stopped('cli-error');
    throw error;
  } finally {
    release();
  }
  budget?.settle(output.cost ?? estimateCost(output.tokens, model.rates), output.launched);
  rememberLimits(ctx, provider.id, output);
  if (!refsKept()) {
    stopped('cli-error');
    throw new Error('the session moved a branch or a tag; check git log --all --oneline -5');
  }
  return { ...output, ...launch, elapsed: awake(output.sleptSeconds ?? 0) };
}

/** Run a station on a copy of the checkout, waiting out or stopping on a usage limit like a build does. */
export async function runAside(ctx: Context, run: TicketRun, agent: Agent, station: Station): Promise<AgentRun> {
  // The limits and the waiting are the station's agent's, not the builder's.
  const own: TicketRun = { ...run, agent: { ...run.agent, ...agent } };
  for (let waits = 0; ; ) {
    waits = await holdForLimit(ctx, own, waits);
    const attempt = await withSnapshotWorktree(ctx, (cwd) => session(ctx, own, agent, cwd, station));
    if (!attempt.limit) return attempt;
    recordUsage(ctx, run, reload(ctx, run.ticket)!, station.role === 'review' ? 'Review failed' : 'Plan failed', attempt, {}, { agent: own.agent, role: station.role });
    waits = await afterLimit(ctx, own, attempt.limit, waits);
  }
}
