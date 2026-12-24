/** One agent run: launch it, and keep its record on the ticket. */
import { join, relative } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Context } from '../context.ts';
import { hold, SESSION_ENV } from '../budget/session.ts';
import { logSettings } from '../release/log.ts';
import { recordedRoute } from '../providers/index.ts';
import { estimateCost, type LiveRequest, type RunOutput } from '../providers/types.ts';
import { TIMES_ENV } from '../times.ts';
import { painter, useColor } from '../style.ts';
import type { Ticket } from '../tickets/schema.ts';
import { onlyApprovalLeft } from '../tickets/review.ts';
import type { AgentAttempt } from '../usage/usage.ts';
import { LIMIT_REPORT_ENV } from './limited.ts';
import { endedOnLimit, rememberLimits } from './limits.ts';
import { buildPrompt } from './prompt.ts';
import { fromTrace, guardRecord, INTERRUPTED, RUNNING, stopReasonFor, usageFields, writeRecord, gitCommonDir } from './record.ts';
import { asking, doing, heartbeat, liveSession, startStatus } from './status.ts';
import { reload, type TicketRun } from './types.ts';

export type AgentRun = RunOutput & {
  started: number;
  /** Awake seconds. */
  elapsed: number;
  promptBytes: number;
  trace: string;
  criteria: number;
};

/** A resumed session already holds the ticket and the rules: it needs only the failure. */
export const resumePrompt = (ticket: Ticket, feedback: string) =>
  `You are still working on ticket ${ticket.id}, in the same checkout. The runner's checks did not pass. Fix this, tick only what you verified, and return your result again.\n\n${feedback}`;

export type GateRecord = {
  gateSeconds?: number; gateFailure?: string; flakyTests?: string[];
  gateSteps?: { name: string; seconds: number }[];
  load?: number;
  /** Time slept during the checks. */
  sleptSeconds?: number;
};

function toRecord(run: Pick<TicketRun, 'agent'>, attempt: AgentRun, outcome: string, gate: GateRecord = {}): AgentAttempt {
  const { provider, model, effort } = run.agent;
  const slept = (attempt.sleptSeconds ?? 0) + (gate.sleptSeconds ?? 0);
  return {
    startedAt: new Date(attempt.started).toISOString(),
    provider: provider.id,
    agent: provider.name,
    model: model.id,
    effort,
    ...recordedRoute(provider) && { route: recordedRoute(provider) },
    outcome,
    seconds: attempt.elapsed,
    ...(slept ? { sleptSeconds: slept } : {}),
    ...gate.gateSeconds === undefined ? {} : { gateSeconds: gate.gateSeconds },
    ...gate.gateSteps?.length ? { gateSteps: gate.gateSteps } : {},
    ...gate.load === undefined ? {} : { load: gate.load },
    ...gate.gateFailure ? { gateFailure: gate.gateFailure.slice(0, 300) } : {},
    ...gate.flakyTests?.length ? { flakyTests: gate.flakyTests } : {},
    promptBytes: attempt.promptBytes,
    criteria: attempt.criteria,
    trace: attempt.trace,
    ...attempt.sessionId ? { session: attempt.sessionId } : {},
    ...(attempt.partial ? { partial: true } : {}),
    ...usageFields(attempt, model),
  };
}

/** What a run through the project's OpenCode server needs, when `agents.opencode.live` is on. */
function liveRequest(ctx: Context, run: TicketRun, ticket: Ticket): LiveRequest | undefined {
  const { live, port, questionMinutes } = ctx.config.agents.opencode;
  if (!live || !run.agent.provider.route) return undefined;
  return {
    gitDir: gitCommonDir(ctx),
    // The main checkout is listed first, from whichever worktree this is asked.
    root: ctx.git('worktree', 'list', '--porcelain').split('\n')[0]!.slice('worktree '.length),
    port, ticket: ticket.id, title: ticket.title, questionMs: questionMinutes * 60_000,
    onSession: (session) => liveSession(run, session),
    onQuestion: (question) => asking(run, question),
  };
}

export async function runAttempt(
  ctx: Context, run: TicketRun, { version, feedback, takeover, round, retries, resume, keepSession }: {
    version?: string; feedback: string; takeover: string; round: number; retries: number;
    /** The session to continue, told only what failed. */
    resume?: string; keepSession?: boolean;
  },
): Promise<AgentRun> {
  const p = painter(useColor());
  const { provider, model, effort, source } = run.agent;
  const ticket = reload(ctx, run.ticket)!;
  const number = (ticket.agentUsage?.length ?? 0) + 1;
  ctx.log(`\n${p.bold(`Running ${ticket.id}`)} ${p.dim('—')} ${ticket.title} ${p.dim(`(${provider.name}, ${model.id}, ${effort} effort, ${source}${round ? `, retry ${round} of ${retries}` : ''})`)}`);
  const log = logSettings(ctx.config);
  const progress = log ? readFileSync(join(ctx.root, log.path), 'utf8') : '';
  const prompt = resume ? resumePrompt(ticket, feedback) : buildPrompt(ctx, ticket, { progress, version, gateFailure: feedback, takeover });
  const tracePath = join(run.files.logDir, `attempt-${number}.jsonl`);
  const started = Date.now();
  const { maxMinutes, idleMinutes, claudeTools, codexClientName, claude: claudeOptions } = ctx.config.agents;
  const budget = hold(ctx, ticket.id, { provider: provider.id, model: model.id, effort });
  startStatus(ctx, run, 'agent');

  const launch = { started, promptBytes: Buffer.byteLength(prompt), trace: relative(ctx.root, tracePath), criteria: ticket.criteria.length };
  const open = { ...toRecord(run, { ...launch, elapsed: 0, launched: true, tokens: null }, RUNNING), pid: process.pid };
  writeRecord(ctx, ticket.file, open);
  let sleptMs = 0;
  const awake = (slept: number) => Math.max(0, Math.round((Date.now() - started) / 1000) - slept);
  const release = guardRecord(ctx, () => {
    const slept = Math.round(sleptMs / 1000);
    const spent = fromTrace(ctx, provider.id, model, launch.trace, recordedRoute(provider));
    const record = toRecord(run, { ...spent, ...launch, elapsed: awake(slept), sleptSeconds: slept, launched: true, partial: true, tokens: spent.tokens ?? null }, INTERRUPTED);
    writeRecord(ctx, ticket.file, { ...record, stopReason: 'interrupted' });
  });
  let output: RunOutput;
  try {
    output = await provider.run({
      cwd: ctx.root, prompt, model, effort, schemaPath: run.files.schema, tracePath, timeoutMs: maxMinutes * 60_000, idleMs: idleMinutes * 60_000, claudeTools, claudeOptions, codexClientName, resume, keepSession,
      opencode: { maxRetryWaitMs: ctx.config.agents.opencode.maxRetryWaitMinutes * 60_000 }, live: liveRequest(ctx, run, ticket),
      // Tells hooks and tools inside the agent that the runner owns this session.
      // A `factory run` the agent starts itself (a project's own tests, say) is not part of this session.
      env: { ...ctx.env, FACTORY_RUN: '1', [SESSION_ENV]: undefined, FACTORY_UNATTENDED: undefined, [TIMES_ENV]: undefined, [LIMIT_REPORT_ENV]: undefined },
      onHeartbeat: (beat) => { sleptMs = beat.sleptMs ?? sleptMs; heartbeat(run, beat.lastOutputAt); },
      onActivity: (activity) => doing(run, activity),
    });
  } catch (error) {
    writeRecord(ctx, ticket.file, { ...open, outcome: INTERRUPTED, stopReason: 'cli-error', seconds: awake(Math.round(sleptMs / 1000)), partial: true });
    throw error;
  } finally {
    release();
  }
  output.limit ??= endedOnLimit(ctx, output);
  const attempt = { ...output, ...launch, elapsed: awake(output.sleptSeconds ?? 0) };
  budget?.settle(output.cost ?? estimateCost(output.tokens, model.rates), output.launched);
  rememberLimits(ctx, provider.id, output);
  // Saved now, so that a crash in the checks still leaves the agent's spend.
  writeRecord(ctx, ticket.file, { ...toRecord(run, attempt, RUNNING), pid: process.pid });
  run.open = attempt;
  return attempt;
}

export function recordUsage(
  ctx: Context, run: TicketRun, ticket: Ticket, outcome: string, attempt: AgentRun, gate: GateRecord = {},
  /** For a station that is not the builder. */
  { agent = run.agent, role, reviewNotes, diff }: { agent?: TicketRun['agent']; role?: 'review' | 'plan'; reviewNotes?: string[]; diff?: string } = {},
): void {
  const stopReason = stopReasonFor(outcome, {
    limit: Boolean(attempt.limit), needsHuman: outcome === 'Blocked' && (Boolean(attempt.result?.question) || onlyApprovalLeft(ticket) || Boolean(ticket.review?.length)),
  });
  writeRecord(ctx, ticket.file, {
    ...toRecord({ agent }, attempt, outcome, gate), stopReason,
    ...role ? { role } : {},
    ...diff ? { diff } : {},
    ...reviewNotes?.length ? { reviewNotes: reviewNotes.map((note) => note.slice(0, 300)) } : {},
  });
  if (run.open === attempt) run.open = undefined;
}
