/** The ticket queue: sequences the stages, one ticket at a time. */
import type { Context } from '../context.ts';
import { parkBranch } from '../git/rebase.ts';
import { agentFor } from '../providers/index.ts';
import type { Ticket } from '../tickets/schema.ts';
import { assertAffordable } from '../budget/check.ts';
import { vocabulary } from '../tickets/schema.ts';
import { agentSettings, enterTicketBranch } from './branch.ts';
import { buildTicket } from './build.ts';
import { openCheckout } from './checkout.ts';
import { LimitError } from './limits.ts';
import { prepareTicket } from './prepare.ts';
import { commitClosedTicket, commitTicket, publishTicket } from './publish.ts';
import { recoverRecords } from './record.ts';
import { selectTicket } from './select.ts';
import { bringMainUpToDate, commitTicketEdits } from './sync.ts';
import { applyHandoff } from './takeover.ts';
import { setPhase, startStatus } from './status.ts';
import { reload, type RunOptions } from './types.ts';
import { waitingMessage } from '../tickets/human.ts';
import { withBranchRecords } from '../tickets/records.ts';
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
  // Agents out of usage: their tickets are left while the others go on.
  const limited = new Set<string>();
  let limitStop: LimitError | undefined;
  const unavailable = (ticket: Ticket) => {
    if (!limited.size) return undefined;
    const { id } = agentFor(agentSettings(ctx), ticket.recommended, choice).provider;
    return limited.has(id) ? `${id} is out of usage` : undefined;
  };
  do {
    let checkout = openCheckout(ctx, { ticketId, epic, handoff });
    let handedFrom: string | undefined;
    if (handoff) {
      ({ checkout, choice, handedFrom } = applyHandoff(ctx, checkout, choice, handoff, ticketId));
      handoff = undefined; // Only the first ticket of a queue.
    }
    const { resumed, branch } = checkout;
    if (resumed && choice.provider && choice.provider !== resumed.provider) {
      throw new Error(`${branch} belongs to ${resumed.provider}. Rerun with --provider ${resumed.provider}, hand it over (${ctx.commands.run} --handoff ${choice.provider}), or start ${choice.provider} from ${ctx.config.git.main}.`);
    }
    if (branch === ctx.config.git.main && ctx.git('status', '--porcelain')) commitTicketEdits(ctx);
    bringMainUpToDate(ctx);
    session.restartOnNewCode();

    const ticket = selectTicket(ctx, checkout, epic, unavailable);
    if (!ticket) {
      if (limitStop) throw limitStop;
      ctx.log('No runnable tickets in progress, ready, or in the backlog.');
      return;
    }
    assertAffordable(ctx, ticket, choice, resumed?.provider);
    const run = enterTicketBranch(ctx, { ticket, checkout, choice, handedFrom }, session.restartOnNewCode);
    startStatus(ctx, run, 'preparing');
    recoverRecords(ctx, run.ticket);
    try {
      if (run.ticket.status !== vocabulary(ctx.config).status.done) {
        const { version, feedback } = prepareTicket(ctx, run);
        if (needsPlan(ctx, reload(ctx, run.ticket)!)) await planTicket(ctx, run);
        await buildTicket(ctx, run, { version, feedback, retries, rerun });
        commitTicket(ctx, run);
      } else await commitClosedTicket(ctx, run);
      await publishTicket(ctx, run, session);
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
      setPhase(run, 'waiting for you');
      const stayed = setAside(ctx, run, session);
      ctx.log(`\n${waitingMessage(ctx, stayed ? reload(ctx, run.ticket)! : withBranchRecords(ctx, [reload(ctx, run.ticket)!])[0]!)}`);
      if (stayed) return;
      continue;
    }
    setPhase(run, 'finished');
  } while (!once);
}
