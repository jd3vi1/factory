/** Keep the run's status.json current: what it is doing now, for `factory status`. */
import type { LiveQuestion } from '../providers/types.ts';
import { WAITING, writeStatus, type RunStatus } from '../runner-status/status.ts';
import type { Context } from '../context.ts';
import type { TicketRun } from './types.ts';

export function startStatus(ctx: Context, run: TicketRun, phase: string): void {
  const now = new Date().toISOString();
  run.status = {
    ticket: run.ticket.id, provider: run.agent.provider.id, model: run.agent.model.id, pid: process.pid,
    startedAt: run.status?.startedAt ?? now, lastOutputAt: now, phase, branch: run.branch, worktree: ctx.root,
    // The session stays open to look at through the checks and the review.
    ...run.status?.live && { live: run.status.live },
  };
  writeStatus(run.files.logDir, run.status);
}

/** Nothing is written before the run's first status. */
export function setPhase(run: TicketRun, phase: string, change: Partial<RunStatus> = {}): void {
  if (!run.status) return;
  const ended = phase === 'finished' || phase === 'stopped' || phase === WAITING;
  run.status = { ...run.status, lastOutputAt: new Date().toISOString(), activity: undefined, gate: undefined, limit: undefined, phase, ...change, ...ended && { live: undefined, question: undefined } };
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

/** A live run's session can be opened from now on. */
export function liveSession(run: TicketRun, session: string): void {
  setPhase(run, run.status?.phase ?? 'agent', { live: { session }, activity: run.status?.activity });
}

/** The agent waits to be told something, or with null, no longer does. */
export function asking(run: TicketRun, question: LiveQuestion | null): void {
  setPhase(run, run.status?.phase ?? 'agent', { question: question ?? undefined, activity: run.status?.activity });
}
