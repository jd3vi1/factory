import type { Ticket } from '../tickets/schema.ts';
import type { AttemptRecord } from './suggest.ts';

/** The recorded runs as the suggestions read them. One that never started says nothing about the agent. */
export function attemptRecords(tickets: Ticket[]): AttemptRecord[] {
  return tickets.flatMap((ticket) => {
    const records: AttemptRecord[] = [];
    for (const run of ticket.agentUsage ?? []) {
      // A review's notes say what the run before it got wrong; its own numbers are not the builder's.
      const built = records.at(-1);
      if (built && run.reviewNotes) built.reviewNotes = [...built.reviewNotes ?? [], ...run.reviewNotes];
      if (run.role || run.outcome === 'Did not start' || run.outcome === 'Running' || run.stopReason === 'interrupted' || run.stopReason === 'usage-limit') continue;
      records.push({
        ticket: ticket.id, epic: ticket.epic, type: ticket.type, agent: run.provider, model: run.model, effort: run.effort, startedAt: run.startedAt,
        passed: run.outcome === 'Check passed', seconds: run.seconds, cost: run.cost, gateFailure: run.gateFailure,
      });
    }
    return records;
  });
}
