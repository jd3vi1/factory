/**
 * `factory run --unattended`: each ticket runs in the batch worktree, so the checkout is never switched and a
 * ticket that stops keeps its own worktree while the next one gets another. Nothing is asked; a ticket that
 * needs a person is left with its question in the summary.
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { budgetRefusal } from '../budget/check.ts';
import { sessionEntries, type Session } from '../budget/session.ts';
import { isAlive } from '../runner-status/status.ts';
import { runInWorktree } from '../runner/batch.ts';
import { leftOut, outOfUsage, type Limited } from '../runner/limited.ts';
import { pendingReleases } from '../runner/select.ts';
import type { AgentChoice } from '../runner/types.ts';
import { matchesEpic, isClosed, stuckReason } from '../tickets/queue.ts';
import { approvalCriteria, asksApproval, waitingOnOwner } from '../tickets/review.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { builderRuns } from '../usage/usage.ts';
import { verifyMain } from '../verify-main/verify.ts';
import { latestTickets, ticketWorktrees } from './records.ts';
import { totals, writeSummary, type Summary, type SummaryTicket } from './summary.ts';

export const UNATTENDED_ENV = 'FACTORY_UNATTENDED';

/** Documented in docs/unattended.md. 1 is any error that kept the run from working. */
export const EXIT = { clean: 0, error: 1, needsPerson: 2, budget: 3 } as const;

export type UnattendedOptions = { ids?: string[]; epic?: string; choice: AgentChoice; retries: number; once: boolean };

/** Outcomes that a second run would only repeat without a person. The others, such as a time cap, are retried. */
const NEEDS_PERSON = new Set(['Blocked', 'Check failed', 'Quick check failed', 'Incomplete release', 'Changes requested']);

/** One unattended run at a time: a schedule can fire while the last one still works. */
function takeLock(ctx: Context): () => void {
  const path = join(ctx.root, ctx.config.paths.runs, 'unattended.lock');
  try {
    writeFileSync(path, String(process.pid), { flag: 'wx' });
  } catch {
    let pid = 0;
    try {
      pid = Number(readFileSync(path, 'utf8'));
    } catch {
      // Gone meanwhile.
    }
    if (pid > 0 && isAlive(pid)) throw new Error(`Another unattended run (process ${pid}) is still working. Nothing was started.`);
    writeFileSync(path, String(process.pid));
  }
  return () => rmSync(path, { force: true });
}

function question(ctx: Context, ticket: Ticket): string {
  const t = ctx.commands.tickets;
  if (ticket.status === vocabulary(ctx.config).status.needsHuman) {
    return `${ticket.question ?? 'A decision is needed.'} ${t} answer ${ticket.id} "<text>"${ticket.plan && !ticket.plan.approved ? ` or ${t} accept ${ticket.id}` : ''}${asksApproval(ctx, ticket) ? ` or ${t} approve ${ticket.id}` : ''}`;
  }
  if (waitingOnOwner(ctx, ticket)) {
    const files = ticket.review?.map(({ path, what }) => `${path} (${what})`).join(', ');
    return `Waiting for your approval: ${approvalCriteria(ticket).map(({ text }) => text).join('; ')}.${files ? ` Look at ${files}.` : ''} ${t} approve ${ticket.id}`;
  }
  const note = ticket.notes?.at(-1)?.text.replace(/\s+/g, ' ').slice(0, 300);
  const failure = ticket.agentUsage?.at(-1)?.gateFailure;
  return note || (failure ? `The gate failed: ${failure}` : `It stopped. Rerun it with ${ctx.commands.run} ${ticket.id} --rerun after looking.`);
}

/** Why this run leaves a ticket alone, or undefined when it can take it. */
function leftAlone(ctx: Context, ticket: Ticket, tickets: Ticket[], held: Map<string, string>): { outcome: 'needs-person' | 'waiting-merge' | 'skipped'; question?: string } | undefined {
  const branch = held.get(ticket.id);
  if (branch) return { outcome: 'waiting-merge', question: `Finished on ${branch}; merge it.` };
  if (ticket.status === vocabulary(ctx.config).status.needsHuman) return { outcome: 'needs-person', question: question(ctx, ticket) };
  const last = ticket.agentUsage?.at(-1)?.outcome;
  if (!ticket.changes && !ticket.answer && (waitingOnOwner(ctx, ticket) || (last && NEEDS_PERSON.has(last)))) return { outcome: 'needs-person', question: question(ctx, ticket) };
  return stuckReason(ctx, ticket, tickets) ? { outcome: 'skipped' } : undefined;
}

/** The queue's order: in progress, ready, then backlog. Named tickets keep the order they were given in. */
function queue(ctx: Context, tickets: Ticket[], { ids, epic }: UnattendedOptions): Ticket[] {
  if (ids) return ids.flatMap((id) => tickets.find((t) => t.id === id) ?? []);
  const { status } = vocabulary(ctx.config);
  return [status.needsHuman, status.inProgress, status.ready, status.backlog].flatMap((wanted) => tickets.filter((t) => t.status === wanted && matchesEpic(t, epic)));
}

function costsSince(ticket: Ticket, seen: number): SummaryTicket['costs'] {
  const costs: SummaryTicket['costs'] = {};
  for (const { cost } of (ticket.agentUsage ?? []).slice(seen)) {
    if (!cost) continue;
    const total = costs[cost.unit] ??= { amount: 0, estimated: false };
    total.amount += cost.amount;
    total.estimated ||= cost.source === 'estimated';
  }
  return costs;
}

export async function runUnattended(ctx: Context, session: Session, options: UnattendedOptions): Promise<number> {
  const startedAt = new Date().toISOString();
  const { main } = ctx.config.git;
  // The queue is read from this folder, so it must hold main's tickets.
  if (ctx.git('branch', '--show-current') !== main) throw new Error(`--unattended reads the queue from ${main}. Switch to it (git switch ${main}), or schedule the run in a clone that stays there.`);
  const unlock = takeLock(ctx);
  // Child runs inherit this and never ask anything.
  ctx.env[UNATTENDED_ENV] = '1';
  const results: SummaryTicket[] = [];
  const seenIds = new Set<string>();
  let stopped: string | undefined;
  let outOfBudget = false;
  let error = false;
  let checks: Summary['checks'] = [];
  const limited: Limited = new Map();
  /** Where a ticket left for a limit says so: its agent's reset. */
  const limitOf = (id: string) => [...limited].find(([, { tickets }]) => tickets.includes(id));
  const none = (ticket: Ticket) => ({ id: ticket.id, title: ticket.title, costs: {}, seconds: 0, attempts: 0 });
  try {
    for (;;) {
      const tickets = latestTickets(ctx);
      const held = pendingReleases(ctx, tickets);
      const ticket = queue(ctx, tickets, options).find((t) => !seenIds.has(t.id) && !isClosed(ctx, t));
      if (!ticket) break;
      seenIds.add(ticket.id);
      const left = leftAlone(ctx, ticket, tickets, held);
      if (left) {
        const reason = left.question ?? stuckReason(ctx, ticket, tickets)!;
        ctx.log(`Leaving ${ticket.id}: ${reason}`);
        results.push({ ...none(ticket), outcome: left.outcome, ...left.question ? { question: left.question } : { where: reason }, ...ticketWorktrees(ctx).has(ticket.id) ? { where: ticketWorktrees(ctx).get(ticket.id)!.dir } : {} });
        continue;
      }
      const limit = leftOut(ctx, limited, ticket, options.choice);
      if (limit) {
        ctx.log(limit);
        const [provider, { resetsAt }] = limitOf(ticket.id)!;
        results.push({ ...none(ticket), outcome: 'out-of-usage', where: outOfUsage(provider, resetsAt) });
        continue;
      }
      const refused = budgetRefusal(ctx, ticket, options.choice);
      if (refused) {
        ctx.log(refused.message);
        results.push({ ...none(ticket), outcome: 'skipped', where: refused.message });
        if (refused.scope === 'ticket') continue;
        stopped = refused.message;
        outOfBudget = true;
        break;
      }

      const seen = ticket.agentUsage?.length ?? 0;
      const began = Date.now();
      const problem = await runInWorktree(ctx, [ticket.id], { choice: options.choice, retries: options.retries, rerun: false, limited });
      const after = latestTickets(ctx).find(({ id }) => id === ticket.id) ?? ticket;
      const attempts = (after.agentUsage ?? []).slice(seen);
      const hit = limitOf(ticket.id);
      if (hit) {
        const [provider, { resetsAt }] = hit;
        results.push({ ...none(ticket), outcome: 'out-of-usage', where: outOfUsage(provider, resetsAt), costs: costsSince(after, seen), seconds: Math.round((Date.now() - began) / 1000) });
        // A ticket that never got to run is not the one `--once` asked for.
        if (options.once && attempts.length) break;
        continue;
      }
      // A wait for a reset leaves an attempt behind that says nothing about the work.
      const tried = attempts.filter(({ outcome }) => outcome !== 'Usage limit');
      const merged = !problem && isClosed(ctx, after);
      const waiting = !problem && !merged && pendingReleases(ctx, [after]).get(after.id);
      const last = attempts.at(-1);
      const place = ticketWorktrees(ctx).get(ticket.id);
      // A question or a rejected review ends the child cleanly, with the ticket parked for a person.
      const parked = after.status === vocabulary(ctx.config).status.needsHuman;
      const needs = parked || (problem && ((last && NEEDS_PERSON.has(last.outcome)) || waitingOnOwner(ctx, after)));
      const first = builderRuns(after.agentUsage)[0];
      results.push({
        id: ticket.id,
        title: ticket.title,
        outcome: merged ? (after.unreleased ? 'waiting-release' : 'released') : waiting ? 'waiting-merge' : needs ? 'needs-person' : 'failed',
        costs: costsSince(after, seen),
        seconds: Math.round((Date.now() - began) / 1000),
        attempts: tried.length,
        ...builderRuns(tried).length ? { firstPass: builderRuns(tried)[0]!.outcome === 'Check passed' } : {},
        ...merged && !after.unreleased ? {
          version: after.version,
          untouched: !(ticket.notes ?? []).some(({ text }) => text.startsWith('Owner asked for changes')) && !builderRuns(ticket.agentUsage).some(({ outcome }) => NEEDS_PERSON.has(outcome)),
          ...first ? { releaseSeconds: Math.round((Date.now() - Date.parse(first.startedAt)) / 1000) } : {},
        } : {},
        ...parked && !problem ? { question: question(ctx, after) } : {},
        ...waiting ? { where: waiting, question: `Finished on ${waiting}; merge it.` } : {},
        ...problem ? {
          where: [place && `${place.branch} in ${place.dir}`, last?.trace && `trace ${last.trace}`].filter(Boolean).join(', ') || problem,
          question: needs ? question(ctx, after) : problem,
        } : {},
      });
      // A CLI that will not start would fail every ticket after this one too.
      if (last?.outcome === 'Did not start') {
        stopped = `The ${last.provider} CLI did not start.`;
        error = true;
        break;
      }
      // Refused before any attempt for a reason that is not the ticket's: the next would be refused too.
      if (problem && !attempts.length && results.length > 1 && results.at(-2)!.outcome === 'failed' && results.at(-2)!.attempts === 0) {
        stopped = 'Two tickets in a row could not be started.';
        error = true;
        break;
      }
      if (options.once) break;
    }
    if (results.some((t) => t.outcome === 'released')) checks = verifyMain(ctx);
  } catch (caught) {
    stopped = (caught as Error).message;
    error = true;
    ctx.log(stopped);
  } finally {
    unlock();
  }
  const waitingForPerson = results.some((t) => t.outcome === 'needs-person' || t.outcome === 'failed' || t.outcome === 'out-of-usage') || checks.some((c) => !c.ok);
  const exitCode = error ? EXIT.error : outOfBudget ? EXIT.budget : waitingForPerson ? EXIT.needsPerson : EXIT.clean;
  writeSummary(session.dir, { startedAt, finishedAt: new Date().toISOString(), exitCode, ...stopped ? { stopped } : {}, tickets: results, checks, ...totals(results) });
  const spentNow = sessionEntries(session).filter((e) => e.estimated).length;
  if (spentNow) ctx.log(`Note: ${spentNow} attempt(s) are counted against the budget by estimate, with no recorded cost.`);
  ctx.log(`Summary: ${join(session.dir, 'summary.md')}`);
  return exitCode;
}
