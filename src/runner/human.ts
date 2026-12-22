/** A run that needs a person leaves its work on the branch and lets the queue go on. */
import type { Context } from '../context.ts';
import { PARK_SUBJECT, parkBranch, worktreeOf } from '../git/rebase.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary } from '../tickets/schema.ts';
import { updateTicket } from '../tickets/store.ts';
import { reload, type TicketRun } from './types.ts';

export class NeedsHuman extends Error {
  readonly ticketId: string;
  constructor(ticketId: string, question: string) {
    super(question);
    this.ticketId = ticketId;
  }
}

/** Store the question and move the ticket to needs-human; without a question, forget an answer that was used. */
export function askHuman(ctx: Context, run: TicketRun, question: string | undefined): void {
  const current = reload(ctx, run.ticket)!;
  if (!question) {
    if (current.answer) updateTicket(ctx, current.file, () => ({ question: undefined, answer: undefined }));
    return;
  }
  updateTicket(ctx, current.file, () => ({ status: vocabulary(ctx.config).status.needsHuman, question, answer: undefined }));
  writeBoard(ctx);
  throw new NeedsHuman(current.id, question);
}

/** Commit the work on the branch and go to main. Returns true when the checkout has to stay on the branch. */
export function setAside(ctx: Context, run: TicketRun, { inWorktree }: { inWorktree: boolean }): boolean {
  const { git } = ctx;
  writeBoard(ctx);
  if (!inWorktree && !worktreeOf(git, ctx.config.git.main)) {
    const parked = parkBranch(ctx, run.branch);
    if (parked.action === 'stop') throw new Error(`${run.ticket.id}: ${parked.message}`);
    return false;
  }
  git('add', '-A');
  if (git('diff', '--cached', '--name-only')) git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', PARK_SUBJECT);
  return true;
}
