/**
 * The attempt record on the ticket. It is written when the agent launches, as `Running`, and settled on every way
 * out, so a run that was stopped still shows what it spent.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { estimateCost, type ModelSpec, type RunOutput } from '../providers/types.ts';
import { isAlive } from '../runner-status/status.ts';
import type { Ticket } from '../tickets/schema.ts';
import { loadTickets, updateTicket } from '../tickets/store.ts';
import type { AgentAttempt, StopReason } from '../usage/usage.ts';

export const RUNNING = 'Running';
export const INTERRUPTED = 'Interrupted';

/** Put `record` on the ticket, in place of the entry this attempt already has (an agent may have dropped it). */
export function writeRecord(ctx: Context, file: string, record: AgentAttempt): void {
  updateTicket(ctx, file, (current) => {
    const all = [...(current.agentUsage ?? [])];
    const at = all.findIndex(({ startedAt, provider }) => startedAt === record.startedAt && provider === record.provider);
    all.splice(at < 0 ? all.length : at, at < 0 ? 0 : 1, record);
    return { agentUsage: all };
  });
}

/** What the provider can tell from the saved event stream of a run that never reported. */
export function fromTrace(ctx: Context, providerId: string, model: ModelSpec, trace: string | undefined): Partial<RunOutput> {
  const provider = ctx.providers[providerId];
  const path = trace && join(ctx.root, trace);
  if (!provider?.fromTrace || !path || !existsSync(path)) return {};
  return provider.fromTrace(readFileSync(path, 'utf8'), model);
}

/** The spend and counters a `RunOutput` carries, as record fields. */
export function usageFields(output: Partial<RunOutput>, model: ModelSpec) {
  const { tokens = null, cost, limits, stats, commands, modelCalls, shellCommands, cliVersion, profile } = output;
  return {
    tokens,
    cost: cost ?? estimateCost(tokens, model.rates),
    ...(commands === undefined ? {} : { commands }),
    ...(modelCalls === undefined ? {} : { modelCalls }),
    ...(shellCommands === undefined ? {} : { shellCommands }),
    ...(cliVersion ? { cliVersion } : {}),
    ...(profile ? { profile } : {}),
    ...(stats ? { stats } : {}),
    ...(limits ? { limits } : {}),
  };
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Call `settle` if the process is interrupted or exits before the returned function is called. */
export function guardRecord(ctx: Context, settle: () => void): () => void {
  const safely = () => {
    try {
      settle();
    } catch (error) {
      ctx.log(`The attempt record could not be written: ${(error as Error).message}`);
    }
  };
  const release = () => {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    process.off('exit', onExit);
  };
  const onExit = () => { release(); safely(); };
  const onSignal = (signal: NodeJS.Signals) => {
    release();
    safely();
    // With no other handler left, the signal still has to end this process.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const signal of SIGNALS) process.on(signal, onSignal);
  process.on('exit', onExit);
  return release;
}

/** Records still `Running` whose runner is gone: it crashed or was killed outright. */
export function recoverRecords(ctx: Context, ticket: Ticket): void {
  const current = loadTickets(ctx).find(({ id }) => id === ticket.id);
  for (const record of current?.agentUsage ?? []) {
    if (record.outcome !== RUNNING || (record.pid !== undefined && record.pid !== process.pid && isAlive(record.pid))) continue;
    const model = Object.values(ctx.providers[record.provider]?.models ?? {}).find(({ id }) => id === record.model) ?? { id: record.model };
    const trace = record.trace && join(ctx.root, record.trace);
    // How long it ran, as far as its last line of output says.
    const seconds = record.seconds || (trace && existsSync(trace) ? Math.max(0, Math.round((statSync(trace).mtimeMs - Date.parse(record.startedAt)) / 1000)) : 0);
    // Tokens already there mean the agent had finished and reported them.
    const spent = record.tokens ? {} : { ...usageFields(fromTrace(ctx, record.provider, model, record.trace), model), partial: true };
    writeRecord(ctx, current!.file, { ...record, ...spent, seconds, outcome: INTERRUPTED, stopReason: 'interrupted' });
    ctx.log(`An earlier run of ${ticket.id} never finished; recorded it as interrupted.`);
  }
}

export function stopReasonFor(outcome: string, { limit, needsHuman }: { limit?: boolean; needsHuman?: boolean } = {}): StopReason {
  if (limit || outcome === 'Usage limit') return 'usage-limit';
  const reasons: Record<string, StopReason> = {
    'Check passed': 'passed', 'Check failed': 'gate', 'Quick check failed': 'quick-check', 'Incomplete release': 'incomplete',
    'Blocked': needsHuman ? 'needs-human' : 'blocked', 'Did not start': 'launch-failed', 'Timed out': 'timeout', 'Stalled': 'stalled',
    'Approved': 'passed', 'Planned': 'needs-human', 'Changes requested': 'review',
    [INTERRUPTED]: 'interrupted',
  };
  return reasons[outcome] ?? 'cli-error';
}
