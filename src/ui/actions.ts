/**
 * What the page can change. Each action does what the command of the same name does, through the same code, and is
 * refused unless the board offers it for that ticket now (`allowed`), so a stale page cannot do what a fresh one would not.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createContext, type Context } from '../context.ts';
import { mainRef, readTicketBranches } from '../git/branches.ts';
import { formatSpec } from '../providers/index.ts';
import { parseHandoff } from '../runner/handoff.ts';
import { unavailable } from '../runner/preflight.ts';
import { acceptTicket } from '../tickets/accept.ts';
import { writeBoard } from '../tickets/board.ts';
import { canDesign, designMissing, designTicket, type Designed } from '../tickets/design.ts';
import { answerTicket } from '../tickets/human.ts';
import { createdWords, looseEnd, splitPlan } from '../tickets/proposals.ts';
import { isClosed, missingDesigns, waitsOn } from '../tickets/queue.ts';
import { writeRecord } from '../tickets/records.ts';
import { approveTicket, asksApproval, requestChanges, waitingOnOwner } from '../tickets/review.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { createTicket, loadTickets, moveTicket, readTicket, recommend, today, updateTicket } from '../tickets/store.ts';
import { ticketWorktrees } from '../unattended/records.ts';
import type { Jobs, RunRequest } from './jobs.ts';
import type { KeptRuns } from './kept.ts';

export type Allowed = 'answer' | 'accept' | 'approve' | 'changes' | 'note' | 'move' | 'recommend' | 'edit' | 'run' | 'design' | 'split';

/** A refusal the page shows as it is. */
export class Refused extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

export type Standing = { live: boolean; pending: boolean };

/** What a person may do with a ticket as it stands. `ticket` is its newest record, `tickets` the board. */
export function allowed(ctx: Context, ticket: Ticket, tickets: Ticket[], { live, pending }: Standing): Allowed[] {
  // A run is writing the ticket: a change now would be lost or conflict with it.
  if (live) return [];
  if (isClosed(ctx, ticket)) return looseEnd(ctx, ticket, tickets) ? ['move', 'split'] : ['move'];
  const { needsHuman } = vocabulary(ctx.config).status;
  if (pending) return ['move'];
  const can: Allowed[] = ['note', 'move'];
  const waiting = ticket.status === needsHuman;
  const owner = !waiting && !ticket.draft && waitingOnOwner(ctx, ticket);
  if (waiting && !ticket.answer) can.push('answer');
  if (ticket.draft || (waiting && ticket.plan && !ticket.plan.approved)) can.push('accept');
  if (owner || (!ticket.answer && asksApproval(ctx, ticket))) can.push('approve', 'changes');
  // Once there is work on a branch, a run holds the ticket to the criteria and agent it started with.
  if (!hasBranch(ctx, ticket.id)) can.push('edit', 'recommend');
  if (!waiting && !owner && !ticket.draft && !waitsOn(ctx, ticket, tickets).length && !missingDesigns(ctx, ticket).length) can.push('run');
  if (canDesign(ctx, ticket, tickets)) can.push('design');
  return can;
}

function hasBranch(ctx: Context, id: string): boolean {
  const heads = ctx.git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  return Object.keys(ctx.providers).some((provider) => heads.includes(`${provider}/${id}`));
}

/** The agent whose branch holds the ticket's work so far: checked out in a worktree, or with commits main lacks. */
export function ownerOf(ctx: Context, ticketId: string): string | null {
  if (!hasBranch(ctx, ticketId)) return null;
  const place = ticketWorktrees(ctx).get(ticketId);
  return place ? place.branch.split('/')[0]!
    : readTicketBranches(ctx.git, Object.keys(ctx.providers), ticketId, mainRef(ctx)).find(({ ahead }) => ahead > 0)?.provider ?? null;
}

/** The options that run a ticket with this agent: a handoff when another one's work is there to be taken over. */
export function agentArgs(ctx: Context, ticketId: string, { agent, model = '', effort = '' }: { agent: string; model?: string; effort?: string }): string[] {
  const spec = formatSpec({ agent, model, effort });
  try {
    parseHandoff(ctx.providers, spec);
  } catch (error) {
    throw new Refused((error as Error).message, 400);
  }
  const owner = ownerOf(ctx, ticketId);
  return owner && owner !== agent ? ['--handoff', spec] : ['--provider', agent, ...model ? ['--model', model] : [], ...effort ? ['--effort', effort] : []];
}

/** Changes when the ticket file does, so an edit begun on an older copy is refused rather than overwriting it. */
export const fingerprint = (ticket: Ticket) => createHash('sha256').update(JSON.stringify(ticket)).digest('hex').slice(0, 16);

const id = z.string().min(1).max(100);
const line = z.string().trim().min(1).max(300).regex(/^[^\r\n]*$/, 'must be one line');
const prose = z.string().trim().min(1).max(20_000);
const fields = {
  title: line, type: line, priority: line, epic: line,
  what: z.string().trim().max(20_000),
  criteria: z.array(z.string().trim().min(1).max(1000)).max(50),
  dependsOn: z.array(id).max(50).optional(),
};
/** Who should do the work, when the person chose. */
export const who = { agent: line.optional(), model: line.optional(), effort: line.optional() };
const actionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('answer'), id, text: prose }),
  z.strictObject({ action: z.literal('accept'), id }),
  /** `only`: which of the tickets it proposes to make. Without it, all of them. */
  z.strictObject({ action: z.literal('approve'), id, only: z.array(line).max(100).optional() }),
  /** Makes what an approved plan proposes, or with an empty `only` settles that none are wanted. */
  z.strictObject({ action: z.literal('split'), id, only: z.array(line).max(100).optional() }),
  z.strictObject({ action: z.literal('changes'), id, text: prose }),
  z.strictObject({ action: z.literal('note'), id, text: prose }),
  z.strictObject({ action: z.literal('move'), id, status: line }),
  z.strictObject({ action: z.literal('recommend'), id, agent: line, model: line, effort: line.optional(), why: line }),
  z.strictObject({ action: z.literal('create'), ...fields, ...who, ready: z.boolean() }),
  z.strictObject({ action: z.literal('edit'), id, version: line, ...fields }),
  z.strictObject({ action: z.literal('run'), ids: z.array(id).max(50), parallel: z.number().int().min(1).max(32), budget: z.number().positive().optional(), epic: line.optional(), ...who, wait: z.boolean().optional(), retries: z.number().int().min(0, 'must be from 0 to 3').max(3, 'must be from 0 to 3').optional(), unattended: z.boolean().optional(),
    /** From the simple view: tried again until an agent is at work (kept.ts). */
    keep: z.boolean().optional() }),
  z.strictObject({ action: z.literal('forget'), id }),
  z.strictObject({ action: z.literal('design'), id: id.optional(), text: z.string().trim().max(5000).optional() }),
  z.strictObject({ action: z.literal('stop'), job: z.number().int() }),
  z.strictObject({ action: z.literal('dismiss'), job: z.number().int() }),
]);
export type Action = z.infer<typeof actionSchema>;

/**
 * The agent, model and effort a person chose, checked as `--handoff` checks them. An effort needs a model to go with it,
 * so the agent's usual one is filled in. Undefined when nothing was chosen.
 */
export function chosen(ctx: Context, { agent, model, effort }: { agent?: string; model?: string; effort?: string }): { agent: string; model?: string; effort?: string } | undefined {
  if (!agent && !model && !effort) return undefined;
  const id = agent ?? ctx.config.agents.default;
  const named = model ?? (effort ? ctx.providers[id]?.defaultModel : undefined);
  try {
    parseHandoff(ctx.providers, formatSpec({ agent: id, model: named ?? '', effort: effort ?? '' }));
  } catch (error) {
    throw new Refused((error as Error).message, 400);
  }
  return { agent: id, ...named && { model: named }, ...effort && { effort } };
}

/** What a ticket may wait for: tickets that exist, and none that already waits for this one. */
function checkDependencies(tickets: Ticket[], ids: string[], own?: string): string[] {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const unique = [...new Set(ids)];
  for (const other of unique) {
    if (other === own) throw new Refused(`${own} cannot depend on itself.`, 400);
    if (!byId.has(other)) throw new Refused(`There is no ticket ${other} to depend on.`, 400);
    const seen = new Set<string>();
    const next = [other];
    while (own && next.length) {
      const one = next.pop()!;
      if (one === own) throw new Refused(`${other} already waits for ${own}, so ${own} cannot wait for ${other}.`, 400);
      if (seen.has(one)) continue;
      seen.add(one);
      next.push(...byId.get(one)?.dependsOn ?? []);
    }
  }
  return unique;
}

/** The ticket's worktree when it has one, where a stopped run left its newest record; else this checkout. */
export function home(ctx: Context, ticketId: string): Context {
  const dir = ticketWorktrees(ctx).get(ticketId)?.dir;
  return dir && dir !== ctx.root ? createContext(dir, ctx.config, ctx.env) : ctx;
}

function checkWords(ctx: Context, { type, priority }: { type: string; priority: string }): void {
  const { types, priorities } = vocabulary(ctx.config);
  if (!types.includes(type)) throw new Refused(`Type must be one of ${types.join(', ')}.`, 400);
  if (!priorities.includes(priority)) throw new Refused(`Priority must be one of ${priorities.join(', ')}.`, 400);
}

function move(ctx: Context, ticket: Ticket, current: Ticket, status: string, pending: boolean): string {
  const { status: words, statuses, statusNames } = vocabulary(ctx.config);
  if (!statuses.includes(status) || status === words.needsHuman) throw new Refused(`A ticket cannot be moved to "${status}".`, 400);
  // A person who moves a waiting ticket on has dealt with its question.
  const settled = current.status === words.needsHuman ? { question: undefined, answer: undefined } : {};
  if (ticket.status === words.needsHuman) updateTicket(ctx, ticket.file, () => ({ status, ...settled }));
  else moveTicket(ctx, ticket, status);
  // A stopped run's record hides main's while the ticket is open. A finished one keeps saying so on its branch.
  if (!pending && !isClosed(ctx, { ...ticket, status })) writeRecord(ctx, ticket, () => ({ status, ...settled }));
  return `${ticket.id} moved to ${statusNames[status]}.`;
}

/** What the ticket code says is wrong is for the person, not a fault of the board. */
function refusing<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw new Refused((error as Error).message);
  }
}

export type Board = { tickets: Ticket[]; standing: (ticketId: string) => Standing };

export function start(ctx: Context, jobs: Jobs, request: RunRequest): { message: string; job: number } {
  const { ids, epic, unattended } = request;
  const problems = unavailable(ctx);
  if (problems.length) throw new Refused(problems.join('\n'));
  try {
    ctx.git('rev-parse', '--verify', '--quiet', mainRef(ctx));
  } catch {
    throw new Refused(`There is no ${ctx.config.git.main} branch. Commit on it first.`);
  }
  // It reads the queue from main, and a run that asks nothing must not end at once over that.
  if (unattended && ctx.git('branch', '--show-current') !== ctx.config.git.main) throw new Refused(`An unattended run reads the queue from ${ctx.config.git.main}. Switch to it first: git switch ${ctx.config.git.main}`);
  if (!ids.length && jobs.list(ctx).some((job) => job.kind === 'run' && !job.ids.length && (job.state === 'running' || job.state === 'stopping'))) throw new Refused('The queue is already running.');
  const { id } = jobs.start(ctx, request);
  return { message: ids.length ? `Started ${ids.join(', ')}.` : epic ? `Started the queue for ${epic}.` : 'Started the queue.', job: id };
}

/** Does it, and returns what to tell the person. `board` is read just before, so the check is of the present. */
export function perform(ctx: Context, jobs: Jobs, board: Board, body: unknown, kept?: KeptRuns): { message: string; id?: string; job?: number } {
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) {
    const { path, message } = parsed.error.issues[0]!;
    throw new Refused(`${path.join(' ') || 'Request'}: ${message}`, 400);
  }
  const act = parsed.data;
  if (act.action === 'stop') {
    if (!jobs.stop(act.job)) throw new Refused('That run has already ended.');
    return { message: 'Stopping. The work so far is kept.' };
  }
  if (act.action === 'dismiss') {
    if (!jobs.dismiss(act.job)) throw new Refused('That run is still going.');
    return { message: 'Dismissed.' };
  }
  if (act.action === 'forget') {
    if (!kept?.drop(act.id)) throw new Refused(`${act.id} is not being tried again.`);
    return { message: `${act.id} is not tried again by itself.` };
  }
  const check = (ticketId: string, action: Allowed): Ticket => {
    const current = board.tickets.find((ticket) => ticket.id === ticketId);
    if (!current) throw new Refused(`There is no ticket ${ticketId}.`, 404);
    const standing = board.standing(ticketId);
    if (!allowed(ctx, current, board.tickets, standing).includes(action)) {
      throw new Refused(standing.live ? `${ticketId} is being run. Wait for the run to end, or stop it.` : `${ticketId} has changed, and this no longer applies to it.`);
    }
    return current;
  };
  if (act.action === 'run') {
    const ids = [...new Set(act.ids)];
    for (const one of ids) check(one, 'run');
    if (act.keep && kept) {
      if (ids.length !== 1) throw new Refused('Only one ticket at a time is tried again by itself.', 400);
      // Of two with one number, the list shows the last.
      kept.add(board.tickets.findLast((ticket) => ticket.id === ids[0])!);
      return { message: `Started ${ids[0]}.` };
    }
    const { agent, model, effort, parallel, budget, epic, wait, retries, unattended } = act;
    if (agent && ids.length !== 1) throw new Refused('Choose an agent for one ticket at a time.', 400);
    if (unattended && parallel > 1) throw new Refused('An unattended run builds one ticket at a time. Set tickets at once to 1, or leave unattended off.', 400);
    const args = agent ? agentArgs(ctx, ids[0]!, { agent, model, effort }) : undefined;
    if (unattended && args?.[0] === '--handoff') throw new Refused(`An unattended run cannot hand ${ids[0]} to another agent. Build it without unattended, or keep its agent.`, 400);
    return start(ctx, jobs, { ids, parallel, budget, epic, agent: args, wait, retries, unattended });
  }
  if (act.action === 'create') {
    checkWords(ctx, act);
    const { ready, backlog } = vocabulary(ctx.config).status;
    const choice = chosen(ctx, act);
    const agent = ctx.providers[choice?.agent ?? ctx.config.agents.default]!;
    const dependsOn = checkDependencies(board.tickets, act.dependsOn ?? []);
    const ticket = createTicket(ctx, act.type, act.priority, act.epic, act.title, {
      what: act.what, criteria: act.criteria.map((text) => ({ checked: false, text })), status: act.ready ? ready : backlog,
      recommended: { agent: agent.id, model: choice?.model ?? agent.defaultModel, effort: choice?.effort ?? agent.defaultEffort, why: choice ? 'Chosen on the board.' : 'The default agent.' },
      ...dependsOn.length && { dependsOn },
    });
    writeBoard(ctx);
    return { message: `Created ${ticket.id}.`, id: ticket.id };
  }
  if (act.action === 'design') {
    if (act.id) check(act.id, 'design');
    let designed: Designed;
    try {
      designed = act.id ? designTicket(ctx, readTicket(ctx, act.id), board.tickets, { changes: act.text }) : designMissing(ctx, () => loadTickets(ctx));
    } catch (error) {
      throw new Refused((error as Error).message);
    }
    writeBoard(ctx);
    const { made, joined } = designed;
    const names = (some: Ticket[]) => some.map((one) => one.id).join(', ');
    if (!made.length && !joined.length) return { message: 'No open ticket is missing its design.' };
    return { message: made.length ? `Created ${names(made)}. Build ${made.length > 1 ? 'them' : 'it'} to have the design drawn.` : `${act.id ?? 'They'} now waits for ${names(joined)}.`, id: (made[0] ?? joined[0])!.id };
  }
  const current = check(act.id, act.action);
  const place = home(ctx, act.id);
  const own = readTicket(ctx, act.id);
  let message: string, created: string | undefined;
  switch (act.action) {
    case 'answer': {
      const made = answerTicket(ctx, own, act.text);
      message = made ? `Approved ${act.id}.${createdWords(made)} Run it to finish and release.` : `Answered ${act.id}. It is ready to run.`;
      break;
    }
    case 'accept': acceptTicket(ctx, own); message = `Accepted ${act.id}. It is ready to run.`; break;
    case 'approve': {
      const { made } = refusing(() => approveTicket(place, readTicket(place, act.id), { only: act.only, board: ctx }));
      message = `Approved ${act.id}.${createdWords(made)} Run it to finish and release.`;
      break;
    }
    case 'split': {
      const made = refusing(() => splitPlan(ctx, own, act.only));
      message = made.length ? createdWords(made).trim() : `No tickets follow from ${act.id}.`;
      created = made.length === 1 ? made[0]!.id : undefined;
      break;
    }
    case 'changes': requestChanges(place, readTicket(place, act.id), act.text); message = `Recorded the changes for ${act.id}. The next run makes them.`; break;
    case 'note':
      writeRecord(place, readTicket(place, act.id), (data) => ({ notes: [...(data.notes ?? []), { date: today(), text: act.text.replace(/\s+/g, ' ') }] }));
      message = `Noted on ${act.id}.`;
      break;
    case 'move': message = move(ctx, own, current, act.status, board.standing(act.id).pending); break;
    case 'recommend': {
      const { agent, model, effort, why } = act;
      recommend(ctx, own, { agent, model, ...effort && { effort }, why });
      message = `${act.id} will run with ${agent} ${model}.`;
      break;
    }
    case 'edit': {
      if (fingerprint(own) !== act.version) throw new Refused(`${act.id} changed while you were editing it. Copy your text, reopen the ticket and try again.`);
      checkWords(ctx, act);
      const { title, type, priority, epic, what, criteria } = act;
      const dependsOn = act.dependsOn && checkDependencies(board.tickets, act.dependsOn, act.id);
      // A criterion keeps its tick only while its words stay the same.
      const ticked = new Map(own.criteria.filter(({ checked }) => checked).map((one) => [one.text, one]));
      updateTicket(ctx, own.file, () => ({ title, type, priority, epic, what, criteria: criteria.map((text) => ticked.get(text) ?? { checked: false, text }), ...dependsOn && { dependsOn: dependsOn.length ? dependsOn : undefined } }));
      message = `Saved ${act.id}.`;
    }
  }
  writeBoard(ctx);
  return { message, ...created && { id: created } };
}
