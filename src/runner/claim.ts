/** Take the ticket before touching anything, so two runners never work on one. */
import type { Context } from '../context.ts';
import type { Lock } from '../lock/lock.ts';
import { lockTicket, Taken, ticketLockName } from '../lock/runner.ts';
import { painter, useColor } from '../style.ts';
import type { Ticket } from '../tickets/schema.ts';
import { selectTicket } from './select.ts';
import type { Checkout } from './types.ts';

export type Claim = { take: (id: string) => void; release: () => void };

/** At most one ticket at a time; taking the one already held does nothing. */
export function ticketClaim(ctx: Context): Claim {
  let lock: Lock | undefined;
  return {
    take(id) {
      if (lock?.name === ticketLockName(id)) return;
      lock?.release();
      lock = lockTicket(ctx, id);
    },
    release() {
      lock?.release();
      lock = undefined;
    },
  };
}

/** The next ticket nobody else is running, claimed. A named or resumed ticket that is taken stops the run. */
export function claimNext(ctx: Context, claim: Claim, checkout: Checkout, epic?: string): Ticket | undefined {
  const busy = new Set<string>();
  for (;;) {
    const ticket = selectTicket(ctx, checkout, epic, busy);
    if (!ticket) return undefined;
    try {
      claim.take(ticket.id);
      return ticket;
    } catch (error) {
      if (!(error instanceof Taken) || checkout.named || checkout.resumed) throw error;
      ctx.log(painter(useColor()).dim(`Skipping ${ticket.id} (${ticket.title}): another run has it.`));
      busy.add(ticket.id);
    }
  }
}
