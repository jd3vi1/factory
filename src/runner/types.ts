/** What the stages pass to each other. */
import type { Context } from '../context.ts';
import type { Agent } from '../providers/index.ts';
import type { RunStatus } from '../runner-status/status.ts';
import { loadTickets } from '../tickets/store.ts';
import type { Ticket } from '../tickets/schema.ts';
import type { AgentRun } from './attempt.ts';
import type { Handoff } from './handoff.ts';

export type AgentChoice = { provider?: string; model?: string; effort?: string };

export type RunOptions = {
  once: boolean;
  rerun: boolean;
  retries: number;
  epic?: string;
  ticketId?: string;
  choice: AgentChoice;
  handoff?: Handoff;
};

/** The checkout a ticket is picked from: the main branch, or a ticket branch being resumed. */
export type Checkout = {
  branch: string;
  /** Set on a ticket branch. */
  resumed?: { provider: string; ticketId: string };
  /** The ticket named on the command line. */
  named?: Ticket;
};

/** One ticket on its branch, ready to be built and released. */
export type TicketRun = {
  ticket: Ticket;
  branch: string;
  agent: Agent;
  /** Main as it was when the ticket was taken; `version` is undefined in a project without versions. */
  base: { sha: string; version: string | undefined };
  /** The branch's HEAD when building starts. */
  start: string;
  /** How often its conflicts with main were given to the agent. */
  conflictRounds?: number;
  /** Told to the first attempt after a handoff. */
  takeover: string;
  files: { logDir: string; log: string; failure: string; schema: string };
  /** The attempt whose record on the ticket is still `Running`. */
  open?: AgentRun;
  /** What the quick check just passed, and the files it passed on. */
  quickPassed?: { tree: string; commands: Set<string> };
  /** As last written to status.json. */
  status?: RunStatus;
};

/** The ticket as its file now reads: an agent or a rebase may have changed it. Undefined when it is gone; an invalid file throws. */
export function reload(ctx: Context, ticket: Ticket): Ticket | undefined {
  return loadTickets(ctx).find(({ id }) => id === ticket.id);
}
