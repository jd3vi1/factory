/** The ticket queue: sequences the stages, one ticket at a time. */
import type { Context } from '../context.ts';
import { parkBranch } from '../git/rebase.ts';
import { agentFor } from '../providers/index.ts';
import type { Ticket } from '../tickets/schema.ts';
import { assertAffordable } from '../budget/check.ts';
import { lockCheckout, withReleaseLock } from '../lock/runner.ts';
import { readTicket } from '../tickets/store.ts';
import { vocabulary } from '../tickets/schema.ts';
import { agentSettings, enterTicketBranch } from './branch.ts';
import { buildTicket } from './build.ts';
import { openCheckout } from './checkout.ts';
import { LimitError } from './limits.ts';
import { prepareTicket } from './prepare.ts';
import { commitClosedTicket, commitTicket, publishTicket } from './publish.ts';
import { claimNext, ticketClaim } from './claim.ts';
import { recoverRecords, stopOrphan } from './record.ts';
import { renumberClashes } from '../tickets/renumber.ts';
import { bringMainUpToDate, commitTicketEdits } from './sync.ts';
import { applyHandoff } from './takeover.ts';
import { setPhase, startStatus } from './status.ts';
import { reload, type RunOptions, type TicketRun } from './types.ts';
import { waitingMessage } from '../tickets/human.ts';
import { withBranchRecords } from '../tickets/records.ts';
import { WAITING } from '../runner-status/status.ts';
import { NeedsHuman, setAside } from './human.ts';
import { planTicket } from './planning.ts';
import { needsPlan } from '../tickets/plan.ts';

export type Session = {
  /** Restarts the process when a pull or rebase changed the runner or its config. */
  restartOnNewCode: () => void;
  /** Set in the child run that works inside a batch worktree. */
  inWorktree: boolean;
};

export async function runQueue(ctx: Context, options: RunOptions, session: Session): Promise<void> {
  const { once, rerun, retries, epic, ticketId } = options;
  let { choice, handoff } = options;
  const checkoutLock = lockCheckout(ctx);
  const claim = ticketClaim(ctx);
  let current: TicketRun | undefined;
  // Ctrl-C keeps the work, records that the run was stopped and frees its locks. Deferred, so the agent hears it
  // first; then the signal is sent again with nothing left to catch it.
  const interrupt = (signal: NodeJS.Signals) => setImmediate(() => {
    if (current) setPhase(current, 'stopped');
    claim.release();
    checkoutLock.release();
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
    process.kill(process.pid, signal);
  });
  process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
  // Agents out of usage: their tickets are left while the others go on.
  const limited = new Set<string>();
  let limitStop: LimitError | undefined;
  const unavailable = (ticket: Ticket) => {
    if (!limited.size) return undefined;
    const { id } = agentFor(agentSettings(ctx), ticket.recommended, choice).provider;
    return limited.has(id) ? `${id} is out of usage` : undefined;
  };
  try {
    do {
      // The ticket asked for is claimed before this run changes anything.
      if (ticketId !== undefined) claim.take(readTicket(ctx, ticketId).id);
      let checkout = openCheckout(ctx, { ticketId, epic, handoff });
      let handedFrom: string | undefined;
      if (checkout.resumed) claim.take(checkout.resumed.ticketId);
      if (handoff) {
        ({ checkout, choice, handedFrom } = applyHandoff(ctx, checkout, choice, handoff, ticketId));
        handoff = undefined; // Only the first ticket of a queue.
      }
      const { resumed, branch } = checkout;
      if (resumed && choice.provider && choice.provider !== resumed.provider) {
        throw new Error(`${branch} belongs to ${resumed.provider}. Rerun with --provider ${resumed.provider}, hand it over (${ctx.commands.run} --handoff ${choice.provider}), or start ${choice.provider} from ${ctx.config.git.main}.`);
      }
      await withReleaseLock(ctx, () => {
        if (branch === ctx.config.git.main && ctx.git('status', '--porcelain')) commitTicketEdits(ctx);
        bringMainUpToDate(ctx);
        // Only for a queue: a ticket asked for by its number is already claimed under it.
        if (ticketId === undefined && !resumed) renumberClashes(ctx);
      });
      session.restartOnNewCode();

      const ticket = claimNext(ctx, claim, checkout, epic, unavailable);
      if (!ticket) {
        if (limitStop) throw limitStop;
        ctx.log('No runnable tickets in progress, ready, or in the backlog.');
        return;
      }
      assertAffordable(ctx, ticket, choice, resumed?.provider);
      const run = current = enterTicketBranch(ctx, { ticket, checkout, choice, handedFrom }, session.restartOnNewCode);
      await stopOrphan(ctx, run.files.logDir);
      startStatus(ctx, run, 'preparing');
      recoverRecords(ctx, run.ticket);
      try {
        // Again when its conflicts with a newer main were given back to the agent.
        do {
          if (run.ticket.status !== vocabulary(ctx.config).status.done) {
            const { version, feedback } = prepareTicket(ctx, run);
            if (needsPlan(ctx, reload(ctx, run.ticket)!)) await planTicket(ctx, run);
            await buildTicket(ctx, run, { version, feedback, retries, rerun });
            commitTicket(ctx, run);
          } else await commitClosedTicket(ctx, run);
        } while (await publishTicket(ctx, run, session) === 'conflict');
      } catch (error) {
        if (!(error instanceof NeedsHuman)) {
          setPhase(run, 'stopped');
          // In a queue, set this ticket aside and go on with the others.
          if (!(error instanceof LimitError) || once || parkBranch(ctx, run.branch).action === 'stop') throw error;
          ctx.log(error.message);
          limited.add(error.provider);
          limitStop = error;
          continue;
        }
        setPhase(run, WAITING);
        const stayed = setAside(ctx, run, session);
        ctx.log(`\n${waitingMessage(ctx, stayed ? reload(ctx, run.ticket)! : withBranchRecords(ctx, [reload(ctx, run.ticket)!])[0]!)}`);
        if (stayed) return;
        current = undefined;
        claim.release();
        continue;
      }
      setPhase(run, 'finished');
      current = undefined;
      claim.release();
    } while (!once);
  } finally {
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
    claim.release();
    checkoutLock.release();
  }
}
