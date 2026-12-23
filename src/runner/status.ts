/** Keep the run's status.json current: what it is doing now, for `factory status`. */
import { writeStatus, type RunStatus } from '../runner-status/status.ts';
import type { Context } from '../context.ts';
import type { TicketRun } from './types.ts';

export function startStatus(ctx: Context, run: TicketRun, phase: string): void {
  const now = new Date().toISOString();
  run.status = {
    ticket: run.ticket.id, provider: run.agent.provider.id, model: run.agent.model.id, pid: process.pid,
    startedAt: run.status?.startedAt ?? now, lastOutputAt: now, phase, branch: run.branch, worktree: ctx.root,
  };
  writeStatus(run.files.logDir, run.status);
}

/** Nothing is written before the run's first status. */
export function setPhase(run: TicketRun, phase: string, change: Partial<RunStatus> = {}): void {
  if (!run.status) return;
  run.status = { ...run.status, lastOutputAt: new Date().toISOString(), activity: undefined, gate: undefined, phase, ...change };
  writeStatus(run.files.logDir, run.status);
}

/** A heartbeat from a working agent: the phase stands, the time it last printed moves. */
export function heartbeat(run: TicketRun, lastOutputAt: number): void {
  setPhase(run, run.status?.phase ?? 'agent', { lastOutputAt: new Date(lastOutputAt).toISOString(), activity: run.status?.activity });
}

/** What the agent is doing now; the phase stands. */
export function doing(run: TicketRun, activity: string): void {
  setPhase(run, run.status?.phase ?? 'agent', { activity });
}
