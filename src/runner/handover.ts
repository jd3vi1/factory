/**
 * Passing a ticket to another agent while its run waits for a usage limit, whoever started it. The run itself makes
 * the switch: whoever asks leaves a request next to the locks, and the waiting run picks it up and goes on.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { lockHolder } from '../lock/lock.ts';
import { locksDir, ticketLockName } from '../lock/runner.ts';
import { agentFor, formatSpec, isInstalled } from '../providers/index.ts';
import { Refused } from '../refused.ts';
import { allRuns } from '../runner-status/all.ts';
import { isAlive, type RunStatus } from '../runner-status/status.ts';
import { painter, useColor } from '../style.ts';
import { agentSettings } from './branch.ts';
import { parseHandoff, performHandoff, planHandoff, recordHandoff, takeoverPrompt, type Handoff } from './handoff.ts';
import { startStatus } from './status.ts';
import { reload, type TicketRun } from './types.ts';

const requestFile = (ctx: Context, id: string) => join(locksDir(ctx), `${ticketLockName(id)}.handover`);

/** The ticket's run that is going now, if one is. */
export const goingRun = (ctx: Context, id: string): RunStatus | undefined =>
  allRuns(ctx).find((run) => run.ticket === id && !run.waits && run.phase !== 'finished' && run.phase !== 'stopped' && isAlive(run.pid)
    && lockHolder(locksDir(ctx), ticketLockName(id))?.pid === run.pid);

/** Ask the waiting run of `id` to go on with another agent. Refused when no run of it waits for a limit. */
export function requestHandover(ctx: Context, id: string, to: Handoff): void {
  const spec = formatSpec({ agent: to.provider, ...to.model && { model: to.model }, ...to.effort && { effort: to.effort } });
  const run = goingRun(ctx, id);
  const holder = lockHolder(locksDir(ctx), ticketLockName(id));
  if (holder && holder.host !== hostname()) throw new Refused(`${id} is being run on another computer (${holder.host}). Hand it over there.`);
  if (!run) throw new Refused(`${id} is not being run. Hand it over with: ${ctx.commands.run} ${id} --handoff ${spec}`);
  if (!run.limit?.handover) throw new Refused(`${id} is being worked on. Stop it first (${ctx.commands.tickets} stop ${id}), then run: ${ctx.commands.run} ${id} --handoff ${spec}`);
  if (run.provider === to.provider) throw new Refused(`${id} is already with ${to.provider}, which is out of usage. Choose another agent.`);
  if (!isInstalled(ctx.providers[to.provider]!, ctx.env)) throw new Refused(`${to.provider} is not installed here. Choose another agent, or see ${ctx.commands.tickets} doctor.`);
  const branches = readTicketBranches(ctx.git, Object.keys(ctx.providers), id, ctx.git('rev-parse', mainRef(ctx)));
  const plan = planHandoff(branches, run.branch, to.provider, id, ctx.commands.run);
  if (plan.action === 'stop') throw new Refused(plan.message);
  mkdirSync(locksDir(ctx), { recursive: true });
  const temporary = `${requestFile(ctx, id)}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: run.pid, spec }));
  renameSync(temporary, requestFile(ctx, id));
}

/** The request left for this process, used up by reading it. One meant for an earlier run is dropped. */
export function takeHandover(ctx: Context, id: string): Handoff | undefined {
  try {
    const { pid, spec } = JSON.parse(readFileSync(requestFile(ctx, id), 'utf8')) as { pid: number; spec: string };
    rmSync(requestFile(ctx, id), { force: true });
    return pid === process.pid ? parseHandoff(ctx.providers, spec) : undefined;
  } catch {
    return undefined;
  }
}

/** Put the run, its branch and its record under the other agent. False, with the reason logged, when the branch cannot move. */
export function switchAgent(ctx: Context, run: TicketRun, to: Handoff): boolean {
  const p = painter(useColor());
  const { id } = run.ticket;
  const from = run.agent.provider.id;
  const plan = performHandoff(ctx, id, to.provider, run.branch);
  if (plan.action !== 'rename') {
    if (plan.action === 'stop') ctx.log(p.fail(`${id} was not handed over: ${plan.message}`));
    return false;
  }
  run.agent = agentFor(agentSettings(ctx), run.ticket.recommended, to, to.provider);
  run.branch = plan.to;
  const ticket = reload(ctx, run.ticket) ?? run.ticket;
  run.takeover = takeoverPrompt(ctx, ticket, from, run.branch);
  recordHandoff(ctx, ticket, from, { provider: to.provider, model: run.agent.model.id, effort: run.agent.effort });
  startStatus(ctx, run, 'preparing');
  ctx.log(p.ok(`Handed ${id} from ${from} to ${to.provider}: ${plan.from} is now ${plan.to}.`));
  return true;
}
