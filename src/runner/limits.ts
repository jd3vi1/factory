/**
 * Usage limits: hold back before launching on an account that is nearly out, and when a run stops on a limit,
 * either wait for the reset or say when it comes. A limit stop does not use up a retry.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Context } from '../context.ts';
import { OUT_OF_USAGE, type ModelSpec, type Provider, type RunOutput } from '../providers/types.ts';
import { painter, useColor } from '../style.ts';
import { loadTickets } from '../tickets/store.ts';
import type { LimitSnapshot, LimitWindow } from '../usage/usage.ts';
import { limitHint } from './handoff.ts';
import { switchAgent, takeHandover } from './handover.ts';
import { setPhase } from './status.ts';
import type { TicketRun } from './types.ts';

/** After this many waits on one ticket the reading is not to be trusted. */
const MAX_WAITS = 3;
/** Past the reset time, for clocks that differ a little. */
const MARGIN_MS = 1000;
/** How often a waiting run looks whether it was handed over, and how often it says that it is still there. */
const LOOK_MS = 1000;
const BEAT_MS = 30_000;

export class LimitError extends Error {
  readonly provider: string;
  /** In epoch seconds, null when unknown. */
  readonly resetsAt: number | null;
  /** As for any run that leaves a ticket unfinished for reasons outside the code. */
  readonly exitCode = 2;

  constructor(provider: string, message: string, resetsAt: number | null = null) {
    super(message);
    this.provider = provider;
    this.resetsAt = resetsAt;
  }
}

/** `resetsAt` is in epoch seconds, null when unknown. */
type Held = { why: string; resetsAt: number | null };

export const resetTime = (resetsAt: number) => `${new Date(resetsAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];

/** The windows that count for `model` and are still running. A recorded reading needs a reset time to be believed. */
function open(snapshot: LimitSnapshot, model: ModelSpec, live: boolean, now: number): LimitWindow[] {
  return snapshot.windows.filter(({ name, resetsAt }) => {
    const applies = ['5h', 'weekly', 'limit'].includes(name) || FAMILIES.some((family) => name.includes(family) && model.id.includes(family));
    return applies && (resetsAt === null ? live : resetsAt * 1000 > now);
  });
}

/** In Git's own folder, which every worktree of the project shares and no commit picks up. */
const file = (ctx: Context, provider: string) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), `factory-limits-${provider}.json`);

/** Keep the latest reading where every later run finds it, whichever branch it starts on. */
export function rememberLimits(ctx: Context, provider: string, { limits, limit }: Pick<RunOutput, 'limits' | 'limit'>, now = Date.now()): void {
  const read = limits?.after ?? limits?.before;
  // A limit that was hit stands until its reset, whatever the meters say.
  const hit: LimitWindow[] = limit?.resetsAt ? [{ name: 'limit', minutes: null, usedPercent: 100, resetsAt: limit.resetsAt }] : [];
  const windows = [...(read?.windows ?? []), ...hit];
  if (!windows.length) return;
  writeFileSync(file(ctx, provider), JSON.stringify({ capturedAt: new Date(now).toISOString(), windows }));
}

/** The newest reading an earlier run left. */
export function recordedLimits(ctx: Context, provider: string): LimitSnapshot | undefined {
  const found: LimitSnapshot[] = [];
  try {
    found.push(JSON.parse(readFileSync(file(ctx, provider), 'utf8')) as LimitSnapshot);
  } catch {
    // No reading kept yet.
  }
  for (const attempt of loadTickets(ctx).flatMap((ticket) => ticket.agentUsage ?? [])) {
    const reading = attempt.provider === provider ? attempt.limits?.after ?? attempt.limits?.before : undefined;
    if (reading) found.push(reading);
  }
  return found.sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)).at(-1);
}

/** Said outright, for when the account gives no reading to compare with. */
const SAYS_OUT = /usage limit (?:was |is |has been )?(?:reached|hit)|(?:reached|hit) (?:the|my|its|your) usage limit|out of usage/i;

/**
 * An agent told that its account is out may wrap up and return blocked by itself. That is a limit stop, not a blocker
 * for a person: it passes at the reset. A ticket that only talks about limits is told apart by the account's reading.
 */
export function endedOnLimit(ctx: Context, { result, limits }: Pick<RunOutput, 'result' | 'limits'>, now = Date.now()): RunOutput['limit'] {
  if (result?.status !== 'blocked' || result.question) return undefined;
  const said = result.handoff.slice(0, 300);
  const windows = ((limits?.after ?? limits?.before)?.windows ?? []).filter(({ resetsAt }) => resetsAt === null || resetsAt * 1000 > now);
  const full = windows.filter(({ usedPercent }) => usedPercent >= Math.min(95, ctx.config.agents.limits.stopAt)).sort((a, b) => (b.resetsAt ?? Infinity) - (a.resetsAt ?? Infinity))[0];
  if (windows.length ? !full || !OUT_OF_USAGE.test(said) && !SAYS_OUT.test(said) : !SAYS_OUT.test(said)) return undefined;
  return { resetsAt: full?.resetsAt ?? null, message: 'it wrapped up by itself' };
}

/** Why `provider` should not be launched now, after warning about windows that are filling. */
export async function heldBy(ctx: Context, provider: Provider, model: ModelSpec, now = Date.now()): Promise<Held | undefined> {
  const { stopAt, warnAt } = ctx.config.agents.limits;
  const live = await provider.readLimits?.({ cwd: ctx.root, env: ctx.env, codexClientName: ctx.config.agents.codexClientName });
  const snapshot = live ?? recordedLimits(ctx, provider.id);
  if (!snapshot) return undefined;
  const windows = open(snapshot, model, Boolean(live), now);
  const describe = ({ name, usedPercent, resetsAt }: LimitWindow) =>
    `the ${provider.id} ${name === 'limit' ? 'usage limit' : `${name} limit`} is at ${Math.round(usedPercent)}%${resetsAt ? `, resetting ${resetTime(resetsAt)}` : ''}`;
  // With several windows full, the last to reset is what a wait has to outlast.
  const full = windows.filter(({ usedPercent }) => usedPercent >= stopAt).sort((a, b) => (b.resetsAt ?? Infinity) - (a.resetsAt ?? Infinity))[0];
  if (full) return { why: describe(full), resetsAt: full.resetsAt };
  for (const window of windows.filter(({ usedPercent }) => usedPercent >= warnAt)) {
    ctx.log(painter(useColor()).warn(`Note: ${describe(window)}.`));
  }
}

/** Wait until the limit resets, or another agent is given the ticket. Ctrl-C ends it; the work is on the branch. */
async function waitForReset(ctx: Context, run: TicketRun, resetsAt: number, handover: boolean): Promise<void> {
  const until = resetsAt * 1000 + MARGIN_MS;
  const what = `waiting for the ${run.agent.provider.id} limit until ${resetTime(resetsAt)}`;
  ctx.log(painter(useColor()).warn(`${run.ticket.id}: ${what}. Ctrl-C to stop; the work stays on ${run.branch}.`));
  const limit = { resetsAt, handover };
  setPhase(run, what, { limit });
  let said = Date.now();
  // In short sleeps against the wall clock, so that a computer that slept does not wait twice.
  while (Date.now() < until) {
    const to = handover ? takeHandover(ctx, run.ticket.id) : undefined;
    if (to && switchAgent(ctx, run, to)) return;
    await delay(Math.max(0, Math.min(LOOK_MS, until - Date.now())));
    if (Date.now() - said < BEAT_MS) continue;
    said = Date.now();
    setPhase(run, what, { limit });
  }
  setPhase(run, 'preparing');
}

/** Wait out the limit, returning the new count of waits, or stop and say what to do instead. */
async function waitOrStop(ctx: Context, run: TicketRun, { why, resetsAt }: Held, waits: number, handover: boolean): Promise<number> {
  const { wait } = ctx.config.agents.limits;
  if (wait && resetsAt !== null && waits < MAX_WAITS) {
    const { provider } = run.agent;
    await waitForReset(ctx, run, resetsAt, handover);
    // Another agent's limits are its own, so its waits are counted from the start.
    return run.agent.provider === provider ? waits + 1 : 0;
  }
  const { id } = run.ticket;
  const provider = run.agent.provider.id;
  const later = resetsAt === null ? 'once it resets' : `after ${resetTime(resetsAt)}`;
  const hint = wait || resetsAt === null ? '' : ' (add --wait to have the runner wait)';
  throw new LimitError(provider, `Stopped at ${id}: ${why}. Its work is kept on ${run.branch}; carry on ${later} with ${ctx.commands.run} ${id}${hint}.${limitHint(ctx, 'usage limit', provider)}`, resetsAt);
}

/**
 * Before a launch: returns once the account has room, with the number of waits so far. With `handover`, the run may come
 * back with another agent, on its branch (`run.agent`, `run.branch`, `run.takeover`).
 */
export async function holdForLimit(ctx: Context, run: TicketRun, waits: number, handover = false): Promise<number> {
  for (;;) {
    const held = await heldBy(ctx, run.agent.provider, run.agent.model);
    if (!held) return waits;
    waits = await waitOrStop(ctx, run, held, waits, handover);
  }
}

/** After a run stopped on a limit. */
export function afterLimit(ctx: Context, run: TicketRun, { resetsAt, message }: NonNullable<RunOutput['limit']>, waits: number, handover = false): Promise<number> {
  const said = message.replace(/\s+/g, ' ').slice(0, 160);
  const why = `${run.agent.provider.name} is out of usage (${said})${resetsAt ? `, resetting ${resetTime(resetsAt)}` : ''}`;
  return waitOrStop(ctx, run, { why, resetsAt }, waits, handover);
}
