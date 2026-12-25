/** Put the ticket on its `<provider>/<id>` branch, on top of main, and choose the agent. */
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isBasedOn, mainProblems, mainRef, planTicketBranch, readTicketBranches } from '../git/branches.ts';
import { rebaseOntoMain, unparkBranch, worktreeOf } from '../git/rebase.ts';
import { nextPatch, versionSourceFor } from '../release/versionSources.ts';
import { releasesInRun } from '../release/when.ts';
import { giveConflict } from './conflict.ts';
import { agentFor } from '../providers/index.ts';
import { painter, useColor } from '../style.ts';
import { writeBoard } from '../tickets/board.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { moveTicket } from '../tickets/store.ts';
import { recordHandoff, takeoverPrompt } from './handoff.ts';
import { reload, type AgentChoice, type Checkout, type TicketRun } from './types.ts';

export const releaseTag = (ctx: Context, version: string) => ctx.config.git.tag.replaceAll('{version}', version);

export const agentSettings = (ctx: Context) => ({ providers: ctx.providers, defaultAgent: ctx.config.agents.default });

/** Main's commit and version, which the release builds on. */
export function readBase(ctx: Context): TicketRun['base'] {
  const sha = ctx.git('rev-parse', mainRef(ctx));
  const { source } = ctx.config.version;
  return { sha, version: source === 'none' || !releasesInRun(ctx.config) ? undefined : versionSourceFor(source).read(ctx.gitRaw('show', `${sha}:${source}`)) };
}

/** Check everything that would stop the release now, before any agent time is spent. */
export function assertReleasable(ctx: Context, base: TicketRun['base']): void {
  if (base.version === undefined) return;
  const problems = mainProblems(ctx, releaseTag(ctx, nextPatch(base.version)));
  if (problems.length) throw new Error(problems.join('\n'));
}

/** From main: resume the ticket's branch that holds work, or start one. */
function switchToBranch(ctx: Context, ticket: Ticket, choice: AgentChoice, base: TicketRun['base']): void {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const p = painter(useColor());
  assertReleasable(ctx, base);
  const target = `${agentFor(agentSettings(ctx), ticket.recommended, choice).provider.id}/${ticket.id}`;
  const plan = planTicketBranch(ctx, readTicketBranches(git, Object.keys(ctx.providers), ticket.id, base.sha), target, choice.provider);
  if (plan.action === 'stop') throw new Error(`${ticket.id}: ${plan.message}`);
  if (plan.action === 'resume') {
    const elsewhere = worktreeOf(git, plan.branch);
    if (elsewhere) throw new Error(`${ticket.id}: ${plan.branch} is checked out in ${elsewhere}. Rerun from there (cd ${elsewhere} && ${ctx.commands.run}), or switch that checkout off the branch.`);
    ctx.log(p.dim(`Resuming ${ticket.id} on ${plan.branch}, which has unmerged work${plan.behind ? ` on an older ${mainBranch}` : ''}.`));
    git('switch', '--quiet', plan.branch);
  } else {
    if (plan.replaces) ctx.log(`${plan.branch} holds nothing ${mainBranch} lacks; starting it again from ${mainBranch}.`);
    git('switch', '--quiet', '-C', plan.branch);
  }
}

const FAILURE = 'gate-failure.txt';
const runDir = (ctx: Context, ticket: Ticket) => join(ctx.root, ctx.config.paths.runs, ticket.id);

/** Work left on an older main is brought up to date rather than refused. */
function rebaseBranch(ctx: Context, ticket: Ticket, branch: string, main: string): { ticket: Ticket; conflict: boolean } {
  const { main: mainBranch } = ctx.config.git;
  const p = painter(useColor());
  ctx.log(p.dim(`${branch} is behind ${mainBranch}; rebasing it onto ${main.slice(0, 7)}.`));
  const rebased = rebaseOntoMain(ctx, branch, main, { leaveConflicts: ctx.config.git.conflictRounds > 0 });
  if (rebased.action === 'stop') throw new Error(`${ticket.id}: ${rebased.message}`);
  const kept = rebased.keptChanges ? ', keeping its uncommitted work' : '';
  const moved = rebased.version ? `; its release moves to ${rebased.version}` : '';
  ctx.log(p.ok(`Rebased ${branch} (${rebased.commits} commits) onto ${mainBranch}${kept}${moved}.`));
  let current = reload(ctx, ticket) ?? ticket;
  if (rebased.conflicts) return { conflict: true, ticket: giveConflict(ctx, { ticket: current, branch, paths: rebased.conflicts, failure: join(runDir(ctx, ticket), FAILURE) }) };
  // A ticket closed before the rebase is closed as the release it is now, not the one it was.
  const { done } = vocabulary(ctx.config).status;
  if (rebased.version && current.status === done && current.version !== rebased.version) current = moveTicket(ctx, current, done, rebased.version);
  writeBoard(ctx);
  return { ticket: current, conflict: false };
}

export function enterTicketBranch(
  ctx: Context,
  { ticket: selected, checkout, choice, handedFrom }: { ticket: Ticket; checkout: Checkout; choice: AgentChoice; handedFrom?: string },
  restartOnNewCode: () => void,
): TicketRun {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const base = readBase(ctx);
  let ticket = selected;
  let { branch, resumed } = checkout;
  let conflict = false;
  if (branch === mainBranch) {
    switchToBranch(ctx, ticket, choice, base);
    branch = git('branch', '--show-current');
    resumed = { provider: branch.slice(0, branch.indexOf('/')), ticketId: ticket.id };
    // A resumed branch may hold a newer copy of the ticket than main.
    ticket = reload(ctx, ticket) ?? ticket;
  }
  if (unparkBranch(git)) ctx.log(painter(useColor()).dim(`Put ${branch}'s parked work back, uncommitted.`));
  if (!isBasedOn(git, base.sha, 'HEAD')) {
    ({ ticket, conflict } = rebaseBranch(ctx, ticket, branch, base.sha));
    // The rebase may have brought a newer runner or config.
    restartOnNewCode();
  }
  const agent = agentFor(agentSettings(ctx), ticket.recommended, choice, resumed?.provider);
  const ticketBranch = `${agent.provider.id}/${ticket.id}`;
  let takeover = '';
  if (handedFrom) {
    takeover = takeoverPrompt(ctx, ticket, handedFrom, ticketBranch);
    recordHandoff(ctx, ticket, handedFrom, { provider: agent.provider.id, model: agent.model.id, effort: agent.effort });
  }
  const logDir = runDir(ctx, ticket);
  return {
    ticket, branch: ticketBranch, agent, base, takeover, start: git('rev-parse', 'HEAD'), ...conflict && { conflictRounds: 1 },
    files: { logDir, log: join(logDir, 'check.log'), failure: join(logDir, FAILURE), schema: join(logDir, 'result.schema.json') },
  };
}
