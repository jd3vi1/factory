/** Which branch this run starts from, leaving a ticket branch that the request is not about. */
import type { Context } from '../context.ts';
import { mainRef } from '../git/branches.ts';
import { parkBranch } from '../git/rebase.ts';
import { painter, useColor } from '../style.ts';
import { isClosed, matchesEpic } from '../tickets/queue.ts';
import { vocabulary } from '../tickets/schema.ts';
import { loadTickets, readTicket } from '../tickets/store.ts';
import { NothingToRun } from './errors.ts';
import type { Checkout, RunOptions } from './types.ts';

/** The provider and ticket a `<provider>/<ticket>` branch name stands for. */
export function parseBranch(ctx: Context, branch: string): Checkout['resumed'] {
  const pattern = new RegExp(`^(${Object.keys(ctx.providers).join('|')})/(${vocabulary(ctx.config).prefix}\\d+)$`);
  const match = pattern.exec(branch);
  return match ? { provider: match[1]!, ticketId: match[2]! } : undefined;
}

export function openCheckout(ctx: Context, { ticketId, epic, handoff }: Pick<RunOptions, 'ticketId' | 'epic' | 'handoff'>): Checkout {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const branch = git('branch', '--show-current');
  const resumed = parseBranch(ctx, branch);
  if (branch !== mainBranch && !resumed) {
    throw new Error(`Run from a checkout on ${mainBranch} or on a <provider>/${vocabulary(ctx.config).prefix}<number> ticket branch (providers: ${Object.keys(ctx.providers).join(', ')}). Switch with: git switch ${mainBranch}`);
  }
  const named = ticketId === undefined ? undefined : readTicket(ctx, ticketId);
  if (named && isClosed(ctx, named)) throw new NothingToRun(named);
  const otherEpic = resumed && !named && epic && !matchesEpic(readTicket(ctx, resumed.ticketId), epic);
  if (otherEpic && handoff) throw new Error('--handoff targets the current ticket. Omit --epic to hand it off, or omit --handoff to run the epic queue.');
  if (!resumed || !((named && resumed.ticketId !== named.id) || otherEpic)) return { branch, resumed, named };

  // Another ticket was asked for: park this branch and go to main, taking its brand new ticket files along.
  const { tickets } = ctx.config.paths;
  const target = named?.id ?? `the "${epic}" queue`;
  const candidates = named ? [named] : loadTickets(ctx).filter((ticket) => !isClosed(ctx, ticket) && matchesEpic(ticket, epic));
  const untracked = new Set(git('ls-files', '--others', '--exclude-standard', '--', tickets).split('\n'));
  const mainFiles = git('ls-tree', '-r', '--name-only', mainRef(ctx), '--', tickets).split('\n');
  const carry = candidates.filter(({ id, file }) =>
    untracked.has(`${tickets}/${file}`) && !mainFiles.some((path) => path.startsWith(`${tickets}/${id}-`)))
    .map(({ file }) => `${tickets}/${file}`);
  const parked = parkBranch(ctx, branch, carry);
  if (parked.action === 'stop') throw new Error(`${target}: ${parked.message}`);
  const kept = parked.keptChanges ? ', its uncommitted work kept in a WIP commit until it resumes' : '';
  ctx.log(painter(useColor()).dim(`Parked ${branch}${kept}. Running ${target} from ${mainBranch}.`));
  return { branch: git('branch', '--show-current'), named };
}
