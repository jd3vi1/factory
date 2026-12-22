/** One agent run: launch it, and add what it did to the ticket. */
import { join, relative } from 'node:path';
import { readFileSync } from 'node:fs';
import type { Context } from '../context.ts';
import { hold, SESSION_ENV } from '../budget/session.ts';
import { logSettings } from '../release/log.ts';
import { estimateCost, type RunOutput } from '../providers/types.ts';
import { painter, useColor } from '../style.ts';
import type { Ticket } from '../tickets/schema.ts';
import { addAgentAttempt } from '../tickets/store.ts';
import { buildPrompt } from './prompt.ts';
import { heartbeat, startStatus } from './status.ts';
import { reload, type TicketRun } from './types.ts';

export type AgentRun = RunOutput & {
  started: number;
  elapsed: number;
  promptBytes: number;
  trace: string;
};

/** A resumed session already holds the ticket and the rules: it needs only the failure. */
export const resumePrompt = (ticket: Ticket, feedback: string) =>
  `You are still working on ticket ${ticket.id}, in the same checkout. The runner's checks did not pass. Fix this, tick only what you verified, and return your result again.\n\n${feedback}`;

export type GateRecord = { gateSeconds?: number; gateFailure?: string; flakyTests?: string[] };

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
  const { maxMinutes, idleMinutes, claudeTools, codexClientName } = ctx.config.agents;
  const budget = hold(ctx, ticket.id, { provider: provider.id, model: model.id, effort });
  startStatus(ctx, run, 'agent');
  const output = await provider.run({
    cwd: ctx.root, prompt, model, effort, schemaPath: run.files.schema, tracePath, timeoutMs: maxMinutes * 60_000, idleMs: idleMinutes * 60_000, claudeTools, codexClientName, resume, keepSession,
    // Tells hooks and tools inside the agent that the runner owns this session.
    // A `factory run` the agent starts itself (a project's own tests, say) is not part of this session.
    env: { ...ctx.env, FACTORY_RUN: '1', [SESSION_ENV]: undefined, FACTORY_UNATTENDED: undefined },
    onHeartbeat: ({ lastOutputAt }) => heartbeat(run, lastOutputAt),
  });
  budget?.settle(output.cost ?? estimateCost(output.tokens, model.rates), output.launched);
  return {
    ...output, started, elapsed: Math.round((Date.now() - started) / 1000),
    promptBytes: Buffer.byteLength(prompt), trace: relative(ctx.root, tracePath),
  };
}

export function recordUsage(
  ctx: Context, run: TicketRun, ticket: Ticket, outcome: string, attempt: AgentRun, gate: GateRecord = {},
  /** For a station that is not the builder. */
  { agent = run.agent, role, reviewNotes }: { agent?: TicketRun['agent']; role?: 'review' | 'plan'; reviewNotes?: string[] } = {},
): void {
  const { provider, model, effort } = agent;
  addAgentAttempt(ctx, ticket, {
    startedAt: new Date(attempt.started).toISOString(),
    provider: provider.id,
    agent: provider.name,
    model: model.id,
    effort,
    outcome,
    ...role ? { role } : {},
    ...reviewNotes?.length ? { reviewNotes: reviewNotes.map((note) => note.slice(0, 300)) } : {},
    seconds: attempt.elapsed,
    ...gate.gateSeconds === undefined ? {} : { gateSeconds: gate.gateSeconds },
    ...gate.gateFailure ? { gateFailure: gate.gateFailure.slice(0, 300) } : {},
    ...gate.flakyTests?.length ? { flakyTests: gate.flakyTests } : {},
    promptBytes: attempt.promptBytes,
    ...attempt.commands === undefined ? {} : { commands: attempt.commands },
    trace: attempt.trace,
    ...attempt.sessionId ? { session: attempt.sessionId } : {},
    ...attempt.profile ? { profile: attempt.profile } : {},
    ...attempt.stats ? { stats: attempt.stats } : {},
    tokens: attempt.tokens,
    cost: attempt.cost ?? estimateCost(attempt.tokens, model.rates),
    ...(attempt.limits ? { limits: attempt.limits } : {}),
  });
}
