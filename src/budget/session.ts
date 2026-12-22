/**
 * One `factory run` and every run it starts share a session folder under the runs folder, named in the
 * environment so a child in a worktree finds the same one.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { loadTickets } from '../tickets/store.ts';
import { formatCost, type CostUnit } from '../usage/usage.ts';
import { estimateAttempt, type Estimate, type Setup } from './estimate.ts';
import { entries, locked, record, spent } from './ledger.ts';

export const SESSION_ENV = 'FACTORY_SESSION';

export type Limits = { perRun?: number; perTicket?: number; unit: CostUnit; assume?: number };
export type Session = { dir: string; limits: Limits };

/** Assumed for a ticket with no history, when the config names nothing. */
const ASSUMED: Record<CostUnit, number> = { usd: 2, credits: 100 };

/** Exit status 3: the budget would not cover the next step. */
export class BudgetError extends Error {
  readonly exitCode = 3;
  readonly scope: 'run' | 'ticket';
  constructor(message: string, scope: 'run' | 'ticket') {
    super(message);
    this.scope = scope;
  }
}

export const sessionsDir = (ctx: Context) => join(ctx.root, ctx.config.paths.runs, 'sessions');

export function limitsFrom(ctx: Context, budget?: number): Limits {
  const given = ctx.config.budget;
  return { unit: given?.unit ?? 'usd', perRun: budget ?? given?.perRun, perTicket: given?.perTicket, assume: given?.assume };
}

/** A new session, with its folder; `ctx.env` then carries it to child runs. */
export function startSession(ctx: Context, limits: Limits): Session {
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 4)}`;
  const dir = join(sessionsDir(ctx), id);
  ensureIgnored(ctx, join(ctx.root, ctx.config.paths.runs));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'session.json'), JSON.stringify(limits) + '\n');
  ctx.env[SESSION_ENV] = dir;
  return { dir, limits };
}

/** The session this run belongs to, or undefined when nothing is being counted. */
export function currentSession(ctx: Context): Session | undefined {
  const dir = ctx.env[SESSION_ENV];
  if (!dir) return undefined;
  try {
    return { dir, limits: JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')) as Limits };
  } catch {
    return undefined;
  }
}

export function estimateFor(ctx: Context, limits: Limits, setup: Setup): Estimate {
  const fallback = limits.assume !== undefined ? { amount: limits.assume, basis: 'budget.assume' }
    : limits.perTicket !== undefined ? { amount: limits.perTicket, basis: 'budget.perTicket' }
      : { amount: ASSUMED[limits.unit], basis: 'the built-in assumption' };
  return estimateAttempt(loadTickets(ctx), setup, limits.unit, fallback);
}

/** Why an attempt on this ticket should not start, or undefined when the budget covers it. */
export function refusal(session: Session, ticket: string, estimate: Estimate): BudgetError | undefined {
  const { perRun, perTicket, unit } = session.limits;
  const money = (amount: number) => formatCost(amount, unit, false);
  const need = `an attempt on ${ticket} is likely to cost up to ${money(estimate.p80)} (median ${money(estimate.median)}; ${estimate.basis})`;
  const onTicket = spent(session.dir, unit, ticket);
  if (perTicket !== undefined && onTicket + estimate.p80 > perTicket + 1e-9) {
    return new BudgetError(`The per-ticket budget of ${money(perTicket)} does not cover it: ${need}${onTicket ? `, and ${money(onTicket)} is spent on it` : ''}. Raise budget.perTicket or split the ticket.`, 'ticket');
  }
  const total = spent(session.dir, unit);
  if (perRun !== undefined && total + estimate.p80 > perRun + 1e-9) {
    return new BudgetError(`The budget of ${money(perRun)} does not cover it: ${money(total)} is spent and ${need}. Raise --budget or budget.perRun, or run it later.`, 'run');
  }
  return undefined;
}

export type Hold = {
  /** `cost` is what the CLI reported or what its tokens priced to; `launched` false means nothing was spent. */
  settle(cost: { amount: number; unit: CostUnit } | null, launched: boolean): void;
};

/** Set the likely cost of an attempt aside before it starts. Throws BudgetError when it is not there to set aside. */
export function hold(ctx: Context, ticket: string, setup: Setup): Hold | undefined {
  const session = currentSession(ctx);
  if (!session) return undefined;
  const { dir, limits } = session;
  const estimate = estimateFor(ctx, limits, setup);
  const key = randomUUID();
  const base = { key, ticket, unit: limits.unit };
  locked(dir, () => {
    const refused = refusal(session, ticket, estimate);
    if (refused) throw refused;
    record(dir, { ...base, amount: estimate.p80, state: 'held', estimated: true });
  });
  return {
    settle(cost, launched) {
      const counted = cost?.unit === limits.unit ? cost.amount : undefined;
      if (counted === undefined && launched) ctx.log(`Warning: no cost in ${limits.unit} was recorded for ${ticket}; counting the estimate, ${formatCost(estimate.p80, limits.unit, true)}.`);
      record(dir, { ...base, amount: counted ?? (launched ? estimate.p80 : 0), state: 'spent', estimated: counted === undefined && launched });
    },
  };
}

export const sessionEntries = (session: Session) => entries(session.dir);
