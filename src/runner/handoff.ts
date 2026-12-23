/**
 * Handing a ticket branch from one agent to another, for when the first one is out of limits or the
 * owner wants a different agent to finish. The branch, its commits and its uncommitted work stay; the
 * branch is renamed to the new agent (`codex/T-157` becomes `claude/T-157`) so the runner's one rule,
 * a ticket branch belongs to the agent in its name, keeps holding.
 */
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches, type TicketBranch } from '../git/branches.ts';
import { getProvider, isInstalled, modelProblem, resolveEffort, splitSpec, type Providers } from '../providers/index.ts';
import type { Ticket } from '../tickets/schema.ts';
import { builderRuns } from '../usage/usage.ts';
import { addNote } from '../tickets/store.ts';

export type Handoff = { provider: string; model?: string; effort?: string };

/** `claude`, `claude/opus`, `claude/opus/high` or `opencode/<model>#<effort>`. */
export function parseHandoff(providers: Providers, spec: string): Handoff {
  const parts = splitSpec(spec);
  if (!parts) throw new Error('--handoff takes <agent>[/<model>[/<effort>]], e.g. claude or claude/opus/high. For OpenCode: opencode/<model>[#<effort>].');
  const { agent: provider, model, effort } = parts;
  const resolved = getProvider(providers, provider);
  const problem = model ? modelProblem(providers, resolved, model) : undefined;
  if (problem) throw new Error(`${problem}.`);
  if (effort) resolveEffort(resolved, effort);
  return { provider, ...(model && { model }), ...(effort && { effort }) };
}

export type HandoffPlan =
  | { action: 'rename'; from: string; fromProvider: string; to: string; replaces: boolean }
  | { action: 'same'; branch: string }
  | { action: 'stop'; message: string };

/**
 * Which branch moves to `to`'s agent. The source is the branch you are on if it belongs to this ticket,
 * otherwise the one branch holding unmerged work. `to`'s own branch is replaced only when it holds nothing.
 */
export function planHandoff(branches: TicketBranch[], current: string, to: string, id: string, run = 'factory run'): HandoffPlan {
  const target = `${to}/${id}`;
  const live = branches.filter(({ ahead }) => ahead > 0);
  const onIt = branches.find(({ name }) => name === current);
  const source = onIt ?? (live.length === 1 ? live[0] : undefined);
  if (!source) {
    return {
      action: 'stop',
      message: live.length > 1
        ? `Several branches hold unmerged work for ${id}: ${live.map(({ name }) => name).join(', ')}. Switch to the one to hand over and rerun.`
        : `${id} has no branch with work to hand over. Start it with ${run} --provider ${to} instead.`,
    };
  }
  if (source.provider === to) return { action: 'same', branch: source.name };
  const clash = branches.find(({ name }) => name === target);
  if (clash && clash.ahead > 0) {
    return { action: 'stop', message: `${target} already holds ${clash.ahead} unmerged commits, so ${source.name} can't take its name. Keep one and delete the other (git branch -D <branch>).` };
  }
  return { action: 'rename', from: source.name, fromProvider: source.provider, to: target, replaces: Boolean(clash) };
}

/** Rename the branch (or switch to the renamed one), returning the plan. Leaves the working tree as it is. */
export function performHandoff(ctx: Context, ticketId: string, to: string, current: string): HandoffPlan {
  const { git } = ctx;
  const main = git('rev-parse', mainRef(ctx));
  const plan = planHandoff(readTicketBranches(git, Object.keys(ctx.providers), ticketId, main), current, to, ticketId, ctx.commands.run);
  if (plan.action !== 'rename') return plan;
  git('branch', plan.replaces ? '-M' : '-m', plan.from, plan.to);
  if (current !== plan.to && current !== plan.from) git('switch', plan.to);
  return plan;
}

/** The dated ticket note that records a handoff. */
export function recordHandoff(ctx: Context, ticket: Ticket, from: string, to: Handoff & { modelId?: string }): void {
  const detail = [to.model ?? to.modelId, to.effort].filter(Boolean).join(', ');
  addNote(ctx, ticket, `Handed off from ${from} to ${to.provider}${detail ? ` (${detail})` : ''}; the branch is now ${to.provider}/${ticket.id}.`);
}

/** What the incoming agent is told: it is continuing someone else's work, not starting. */
export function takeoverPrompt(ctx: Context, ticket: Ticket, from: string, branch: string): string {
  const last = [...builderRuns(ticket.agentUsage)].reverse().find(({ provider }) => provider === from);
  return [
    `You are taking over ${ticket.id} from ${from}, which stopped before the ticket was finished (usage limit, or the owner's choice).`,
    `The branch ${branch} holds its commits and its uncommitted work. Start with \`git status\` and \`git diff ${ctx.config.git.main}\`, read the ticket notes, and build on what is there; don't start over.`,
    'Criteria already ticked were verified by the previous agent: spot-check the ones your change could affect.',
    last ? `Its last run ended: ${last.outcome}.` : '',
  ].filter(Boolean).join('\n');
}

/** A hint for a failed run that looks like a limit: the commands that continue with another agent. */
export function limitHint(ctx: Context, failure: string | undefined, current: string): string {
  if (!failure || !/usage limit|rate limit|quota|out of credits|credits/i.test(failure)) return '';
  // OpenCode is an extra: not offered where it is not installed.
  const others = Object.keys(ctx.providers).filter((id) => id !== current && (id !== 'opencode' || isInstalled(ctx.providers[id]!, ctx.env)));
  return others.length ? ` Out of limits? Continue on this branch with another agent: ${others.map((id) => `${ctx.commands.run} --handoff ${id}`).join(' or ')}.` : '';
}
