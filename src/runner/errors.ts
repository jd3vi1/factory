import type { Ticket } from '../tickets/schema.ts';

/** Ctrl-C ended the run. */
export class Interrupted extends Error {
  readonly exitCode = 130;
}

/** The agent CLI could not start, so every other ticket would fail the same way. */
export class LaunchError extends Error {}

/** The named ticket is already closed (possibly on main only, once its branch is parked): a list skips it. */
export class NothingToRun extends Error {
  constructor(ticket: Ticket, message = `${ticket.id} is ${ticket.status}; there is nothing to run.`) {
    super(message);
  }
}
