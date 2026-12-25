/** What the board page shows, and what it may offer. Reads only: nothing here may write, the board file included. */
import { basename } from 'node:path';
import { allRuns } from '../cli/status.ts';
import type { Context } from '../context.ts';
import { factoryVersion, newerOnDisk } from '../factory-version.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { mergesPull, pullLink } from '../release/pulls.ts';
import { unavailable } from '../runner/preflight.ts';
import { endedOnLimit } from '../runner/limits.ts';
import { INTERRUPTED, RUNNING } from '../runner/record.ts';
import { pendingReleases } from '../runner/select.ts';
import { statusData } from '../runner-status/status.ts';
import { asksApproval, reviewItems, waitingOnOwner } from '../tickets/review.ts';
import { madeDesigns } from '../tickets/design.ts';
import { linkTickets, modeOf } from '../tickets/links.ts';
import { looseEnd, openProposals } from '../tickets/proposals.ts';
import { isClosed, missingDesigns, waitsOn } from '../tickets/queue.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { loadTickets } from '../tickets/store.ts';
import { latestSummary } from '../unattended/summary.ts';
import { latestTickets } from '../unattended/records.ts';
import { isInstalled } from '../providers/index.ts';
import { ticketWarnings } from '../tickets/quality.ts';
import { hasDesigns, madeSomething } from './files.ts';
import { allowed, fingerprint, ownerOf, type Board } from './actions.ts';
import { withoutRoot, type JobView } from './jobs.ts';
import { liveSide } from './live.ts';
import { builderRuns, formatCosts, formatSeconds, formatTokens, summarizeAgentUsage, type AgentAttempt } from '../usage/usage.ts';
import type { UpdateView } from './update.ts';

/** Reading a ticket's branch asks Git the same things again for every ticket; within one request the answers hold. */
function remembering(ctx: Context): Context {
  const seen = new Map<string, string>();
  return {
    ...ctx,
    git: (...args) => {
      const key = args.join('\0');
      let output = seen.get(key);
      if (output === undefined) seen.set(key, output = ctx.git(...args));
      return output;
    },
  };
}

function spend(attempts: readonly AgentAttempt[]) {
  const { costs, costed, tokens, reported, seconds, runs } = summarizeAgentUsage(attempts);
  return {
    runs,
    // Units stay apart: formatCosts joins them, it never adds them.
    cost: costed ? formatCosts(costs) : null,
    tokens: reported ? formatTokens(tokens) : null,
    time: runs ? formatSeconds(seconds) : null,
  };
}

/** What a person has to do for this ticket, if anything, with the commands that do it. */
function needs(ctx: Context, ticket: Ticket, branch: string | undefined) {
  const { status } = vocabulary(ctx.config);
  const { tickets: t } = ctx.commands;
  if (branch) {
    const pr = ctx.config.git.mode !== 'local';
    return { kind: 'merge', question: `Finished on ${branch}. ${pr ? 'Review and merge its pull request' : `Review it, then merge it into ${ctx.config.git.main}`}.`, link: pr ? pullLink(ctx, branch) : null, pull: mergesPull(ctx, branch), commands: pr ? [] : [`git merge --no-ff ${branch}`] };
  }
  const asked = !ticket.answer && asksApproval(ctx, ticket);
  // Whatever its status: where a run is not offered because of the approval, the approval must be.
  if (asked || (!ticket.draft && ticket.status !== status.needsHuman && waitingOnOwner(ctx, ticket))) {
    return { kind: 'approve', question: asked ? ticket.question! : 'Waits for your approval.', commands: [`${t} review ${ticket.id}`, `${t} approve ${ticket.id}`] };
  }
  if (ticket.status === status.needsHuman && !ticket.answer) {
    const plan = ticket.plan && !ticket.plan.approved;
    return {
      kind: 'answer',
      question: ticket.question ?? 'A decision.',
      commands: [`${t} answer ${ticket.id} "<text>"`, ...plan ? [`${t} accept ${ticket.id}`] : []],
    };
  }
  return null;
}

/**
 * Why a ticket in progress stands still when nobody is asked anything: its last run stopped. `kind` is `limit` when the
 * agent ran out of usage, `answered` when a person has dealt with it since, else `stopped`.
 */
function stopped(ctx: Context, ticket: Ticket, last: AgentAttempt | undefined) {
  const note = ticket.notes?.at(-1)?.text ?? '', approved = note === 'Owner approved.';
  const { status } = vocabulary(ctx.config);
  // Approving makes a ticket ready again, and then only its last run is left.
  if (!last || last.outcome === 'Check passed' || (ticket.status !== status.inProgress && !(approved && ticket.status === status.ready))) return null;
  const outcome = last.outcome === RUNNING ? INTERRUPTED : last.outcome;
  // Older records call an agent that wrapped up on a limit blocked.
  const limit = outcome === 'Usage limit' || (outcome === 'Blocked' && endedOnLimit(ctx, { result: { status: 'blocked', handoff: note }, limits: last.limits }, Date.parse(last.startedAt)));
  const answered = Boolean(ticket.changes || ticket.answer || approved);
  const windows = (last.limits?.after ?? last.limits?.before)?.windows ?? [];
  const resets = windows.filter(({ usedPercent, resetsAt }) => resetsAt !== null && usedPercent >= Math.min(95, ctx.config.agents.limits.stopAt)).map(({ resetsAt }) => resetsAt!);
  return {
    kind: answered ? 'answered' : limit ? 'limit' : 'stopped', approved, outcome, agent: last.provider,
    resetsAt: limit && resets.length ? Math.max(...resets) : null,
    why: answered ? null : outcome === 'Blocked' || limit ? withoutRoot(ctx, note) || null : last.gateFailure ? withoutRoot(ctx, last.gateFailure) : null,
  };
}

function headline(ctx: Context) {
  try {
    const { startedAt, exitCode, tickets, stopped } = latestSummary(ctx);
    const count = (outcome: string) => tickets.filter((t) => t.outcome === outcome).length;
    return `Last unattended run ${startedAt.slice(0, 10)}: ${count('released')} released, ${count('needs-person')} waiting for a person, ${count('failed')} failed, exit ${exitCode}${stopped ? ', stopped early' : ''}.`;
  } catch {
    return null; // None yet.
  }
}

/** The board as it is now: the newest record of each ticket, what runs, and what is finished but not merged. */
function survey(ctx: Context, jobs: readonly JobView[]) {
  const tickets = latestTickets(ctx);
  const pending = pendingReleases(ctx, tickets);
  const closed = new Set(tickets.filter((ticket) => isClosed(ctx, ticket)).map(({ id }) => id));
  // A run that died on a ticket since finished is history.
  const runs = statusData(allRuns(ctx)).filter(({ state, ticket }) => state === 'running' || (state === 'dead' && !closed.has(ticket) && !pending.has(ticket)));
  // A run just started has no status yet, but its ticket is taken.
  const taken = new Set([
    ...runs.filter(({ state }) => state === 'running').map(({ ticket }) => ticket),
    ...jobs.filter(({ state }) => state === 'running' || state === 'stopping').flatMap(({ ids }) => ids),
  ]);
  const standing = (id: string) => ({ live: taken.has(id), pending: pending.has(id) });
  return { tickets, pending, runs, standing };
}

/** For checking an action against the present. */
export function uiBoard(ctx: Context, jobs: readonly JobView[]): Board {
  return survey(remembering(ctx), jobs);
}

export const projectName = (ctx: Context) => ctx.config.project.name ?? basename(ctx.root);

export function uiState(context: Context, jobs: readonly JobView[] = [], readOnly = false, update?: UpdateView) {
  const ctx = remembering(context);
  const words = vocabulary(ctx.config);
  const { tickets: t } = ctx.commands;
  const { tickets, pending, runs: working, standing } = survey(ctx, jobs);
  const mains = new Map(loadTickets(ctx).map((ticket) => [ticket.id, fingerprint(ticket)]));
  // Times are sent as instants, so an unchanged project gives an unchanged answer.
  const runs = working.map((run) => {
    const { ticket, provider, model, phase, waits, activity, gate, state, branch, startedAt, lastOutputAt } = run;
    return { ticket, provider, model, phase, ...(waits && { waits }), activity: activity ?? null, gate: gate ?? null, state, branch, startedAt, lastOutputAt, ...liveSide(ctx, run) };
  });
  const { mode, main, push } = ctx.config.git;
  const links = linkTickets(ctx, tickets);
  const asking = new Set(tickets.filter((ticket) => !isClosed(ctx, ticket) && needs(ctx, ticket, pending.get(ticket.id))).map(({ id }) => id));
  return {
    project: projectName(ctx),
    factory: factoryVersion(),
    installed: newerOnDisk(),
    ...(update && { update }),
    readOnly,
    git: { mode, main, push, before: ctx.config.merge.before.map(({ name }) => name), after: ctx.config.merge.after.map(({ name }) => name) },
    limits: { warnAt: ctx.config.agents.limits.warnAt, stopAt: ctx.config.agents.limits.stopAt },
    budgetUnit: ctx.config.budget?.unit ?? 'usd',
    problem: unavailable(ctx).join('\n') || null,
    labels: { ready: words.statusNames[words.status.ready]!, backlog: words.statusNames[words.status.backlog]! },
    types: words.types,
    priorities: words.priorities,
    defaultAgent: ctx.config.agents.default,
    // OpenCode is an extra: not offered where it is not installed.
    agents: Object.values(ctx.providers).filter((one) => one.id !== 'opencode' || one.id === ctx.config.agents.default || isInstalled(one, ctx.env)).map(({ id, name, models, efforts }) => ({ id, name, models: Object.keys(models), efforts })),
    statuses: words.statuses.map((id) => ({ id, label: words.statusNames[id]!, closed: id === words.status.done || id === words.status.wontfix, asks: id === words.status.needsHuman })),
    commands: {
      ui: `${t} ui`,
      run: ctx.commands.run,
      status: `${t} status`,
      create: `${t} new ${words.types[0]} ${words.priorities[1] ?? words.priorities[0]} "<epic>" "<title>"`,
    },
    tickets: tickets.map((ticket) => {
      const live = runs.find((run) => run.ticket === ticket.id && run.state === 'running');
      const attempts = builderRuns(ticket.agentUsage);
      const last = attempts.at(-1);
      const agent = live ?? (last && { provider: last.provider, model: last.model }) ?? (ticket.recommended && { provider: ticket.recommended.agent, model: ticket.recommended.model });
      const { id, title, type, priority, epic, status, what, criteria } = ticket;
      const closed = isClosed(ctx, ticket);
      const asks = closed ? null : needs(ctx, ticket, pending.get(id));
      const offered = allowed(ctx, ticket, tickets, standing(id));
      return {
        id, title, type, priority, epic, status, what, criteria,
        // The newest state of a running ticket is on its branch or worktree: show it as being worked on.
        column: standing(id).live ? words.status.inProgress : status,
        live: live?.phase ?? (standing(id).live ? 'starting' : null),
        agent: agent ? `${agent.provider} ${agent.model}` : null,
        dependsOn: ticket.dependsOn ?? [],
        waitingOn: closed ? [] : waitsOn(ctx, ticket, tickets),
        recommended: ticket.recommended ?? null,
        mode: modeOf(ticket),
        links: links.of(id),
        work: links.work(id),
        /** Open tickets that wait for this one. `next` start as soon as it is finished. */
        frees: closed ? [] : links.frees(id),
        next: closed ? [] : tickets.filter((other) => other.dependsOn?.includes(id) && !isClosed(ctx, other) && waitsOn(ctx, other, tickets).length === 1).map((other) => other.id),
        proposes: ticket.proposes ?? null,
        unmade: openProposals(ticket).length,
        loose: looseEnd(ctx, ticket, tickets) ?? null,
        needs: asks,
        stopped: asks || !offered.includes('run') ? null : stopped(ctx, ticket, last),
        owner: closed ? null : ownerOf(ctx, id),
        can: readOnly ? [] : offered,
        fingerprint: mains.get(id) ?? null,
        plan: ticket.plan && !ticket.plan.approved ? ticket.plan.text : null,
        review: reviewItems(ticket).map(({ path, what }) => ({ path: withoutRoot(ctx, path), what })),
        designs: hasDesigns(ctx, ticket) || (asks !== null && madeSomething(ctx, ticket)),
        designed: !closed && madeDesigns(ctx, ticket).length > 0,
        draws: ticket.design ?? null,
        missingDesigns: closed ? [] : missingDesigns(ctx, ticket),
        warnings: closed || pending.has(id) ? [] : ticketWarnings(ticket),
        source: ticket.source?.url ?? null,
        plain: ticket.plain ?? null,
        notes: (ticket.notes ?? []).slice(-5),
        version: ticket.version ?? null,
        draft: ticket.draft === true,
        spend: spend(ticket.agentUsage ?? []),
        attempts: attempts.length,
        lastAt: last?.startedAt ?? null,
        unreleased: ticket.unreleased === true,
        lastOutcome: last?.outcome ?? null,
      };
    }),
    runs,
    // A run that stops for an approval exits as a failure, but nothing failed when every ticket of it waits for a person.
    jobs: jobs.map((job) => (job.kind === 'run' && job.state === 'failed' && job.ids.length && job.ids.every((id) => asking.has(id)) ? { ...job, state: 'needs you' as const } : job)),
    totals: spend(tickets.flatMap((ticket) => ticket.agentUsage ?? [])),
    unattended: headline(ctx),
  };
}

/** What each of the ticket's branches changes against main, commits only. Undefined for an unknown id. */
export function uiChanges(ctx: Context, id: string) {
  // Only an id of a ticket on the board reaches Git.
  const ticket = loadTickets(ctx).find((candidate) => candidate.id === id);
  if (!ticket) return undefined;
  const main = mainRef(ctx);
  const branches = readTicketBranches(ctx.git, Object.keys(ctx.providers), ticket.id, main).filter(({ ahead }) => ahead > 0);
  return {
    branches: branches.map(({ name }) => ({
      name,
      files: ctx.gitRaw('diff', '--numstat', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', `${main}...refs/heads/${name}`, '--')
        .split('\0').filter(Boolean).map((record) => {
          const [added, deleted, ...path] = record.split('\t');
          // Git prints "-" for a binary file.
          return { path: path.join('\t'), added: added === '-' ? null : Number(added), deleted: deleted === '-' ? null : Number(deleted) };
        }),
    })),
  };
}

const DIFF_LIMIT = 200_000;

/** One changed file's diff. Undefined unless `uiChanges` lists that branch and path. */
export function uiDiff(ctx: Context, id: string, branch: string, path: string): { diff: string; cut: boolean } | undefined {
  const listed = uiChanges(ctx, id)?.branches.find(({ name }) => name === branch)?.files.some((file) => file.path === path);
  if (!listed) return undefined;
  const diff = ctx.gitRaw('diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', `${mainRef(ctx)}...refs/heads/${branch}`, '--', `:(top,literal)${path}`);
  return { diff: diff.slice(0, DIFF_LIMIT), cut: diff.length > DIFF_LIMIT };
}
