/**
 * `--parallel <n>`: up to n tickets at once, each in its own worktree with its own runner process. A ticket
 * waits for what it depends on to reach main; releases take turns through the release lock; one that fails
 * keeps its worktree and branch and never stops the others.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Context } from '../context.ts';
import { CONFIG_FILE } from '../config/defaults.ts';
import { isBasedOn, mainRef } from '../git/branches.ts';
import { agentFor, formatSpec, isInstalled } from '../providers/index.ts';
import { ensureBatchWorktree, gitIn, removeWorktree, worktreeDir } from '../git/worktree.ts';
import { tryLock, type Lock } from '../lock/lock.ts';
import { LOCKS_ENV, locksDir, lockTicket, Taken, withReleaseLock } from '../lock/runner.ts';
import { releasesInRun } from '../release/when.ts';
import { readStatus, writeStatus } from '../runner-status/status.ts';
import { painter, useColor } from '../style.ts';
import { isClosed, matchesEpic, stuckReason } from '../tickets/queue.ts';
import { vocabulary, type Ticket } from '../tickets/schema.ts';
import { renumberClashes } from '../tickets/renumber.ts';
import { loadTickets, parseTicket, readTicket, ticketFilesOf, ticketPath } from '../tickets/store.ts';
import { WORKTREE_ENV } from './batch.ts';
import { agentSettings } from './branch.ts';
import { Interrupted } from './errors.ts';
import type { Handoff } from './handoff.ts';
import { ensureIgnored } from './ignore.ts';
import { resetTime } from './limits.ts';
import { CLI_PATH } from './reload.ts';
import { takePorts, type RunPorts } from './run-ports.ts';
import { logSkip, pendingReleases, withBranchRecords } from './select.ts';
import { bringMainUpToDate, commitTicketEdits } from './sync.ts';
import type { AgentChoice } from './types.ts';
import { clashElsewhere, endWait, showWait, type Clash } from './waits.ts';
import { branchInWorktree, installOnce, lines } from './worktree-ticket.ts';

/** Set on a parallel child, which then ends with one line saying why it stopped. */
export const PARALLEL_ENV = 'FACTORY_PARALLEL';
export const STOPPED_MARK = 'factory-stopped: ';
/** Printed before it when the reason is a usage limit: the agent, then the reset in epoch seconds if known. */
export const LIMITED_MARK = 'factory-limited: ';

/** How long children get to stop after Ctrl-C before they are killed. */
const STOP_GRACE_MS = 15_000;

/** How often a ticket that waits for another run looks whether it may start. */
const LOOK_AGAIN_MS = 1000;

export type ParallelOptions = { limit: number; ids?: string[]; epic?: string; choice: AgentChoice; retries: number; rerun: boolean;
  /** Pass the one named ticket to this agent, with the work on its branch. */
  handoff?: Handoff };

type Outcome = { state: 'released' | 'merged' | 'finished' | 'needs you' | 'waiting' | 'stopped' | 'taken' | 'interrupted' | 'not run' | 'skipped'; detail: string; code?: number | null };

/** A state that leaves nothing for a person to do about the run itself. */
const FINE = new Set<Outcome['state']>(['released', 'merged', 'finished', 'skipped']);

/** What a ticket in needs-human waits for. */
const asks = (ctx: Context, ticket: Ticket) =>
  `${ticket.question ?? 'waiting for you'} (${ctx.commands.tickets} answer ${ticket.id} "<text>")`;

/** The tickets this run will try, in queue order. Named ones are taken as given. */
function candidates(ctx: Context, { ids, epic, rerun }: ParallelOptions, outcomes: Map<string, Outcome>): Ticket[] {
  const { status } = vocabulary(ctx.config);
  const all = withBranchRecords(ctx, loadTickets(ctx));
  const held = pendingReleases(ctx, all);
  if (ids) {
    return [...new Set(ids.map((id) => readTicket(ctx, id).id))].flatMap((id) => {
      const ticket = all.find((other) => other.id === id)!;
      if (ticket.status === status.needsHuman) {
        outcomes.set(id, { state: 'needs you', detail: asks(ctx, ticket) });
        return [];
      }
      const why = isClosed(ctx, ticket) ? `already ${ticket.status}` : held.has(id) ? `finished on ${held.get(id)}, waiting to be merged` : undefined;
      if (why) outcomes.set(id, { state: 'skipped', detail: why });
      return why ? [] : [ticket];
    });
  }
  const order = [status.inProgress, status.ready, status.backlog];
  return all
    .filter((ticket) => order.includes(ticket.status) && matchesEpic(ticket, epic))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))
    .filter((ticket) => {
      // Dependencies are waited for below, not skipped.
      const reason = held.has(ticket.id) ? `finished on ${held.get(ticket.id)}, waiting to be merged`
        : stuckReason(ctx, { ...ticket, dependsOn: [], ...(rerun && { agentUsage: undefined }) }, all);
      if (reason) logSkip(ctx)(ticket, reason);
      return !reason;
    });
}

/** The ticket as `ref` holds it, or undefined. */
function ticketAt(ctx: Context, ref: string, ticket: Ticket): Ticket | undefined {
  try {
    return parseTicket(ctx, ticket.file, ctx.git('show', `${ref}:${ticketPath(ctx, ticket)}`));
  } catch {
    return undefined;
  }
}

/** The source files a ticket's `startHere` names. Prose is left out: many tickets read the same guide. */
export function sharedFiles(ctx: Context, ticket: Ticket): string[] {
  return (ticket.startHere ?? []).map((entry) => entry.trim().split(/[\s:#]/)[0]!.replace(/^`|`$/g, ''))
    .filter((path) => path && !/\.(md|mdx|txt|html|png|jpe?g|svg)$/i.test(path) && statSync(join(ctx.root, path), { throwIfNoEntry: false })?.isFile());
}

/** The run's logs and status outlive its worktree. */
function keepRecords(ctx: Context, dir: string, id: string): void {
  const from = join(dir, ctx.config.paths.runs, id);
  if (!existsSync(from)) return;
  const to = join(ctx.root, ctx.config.paths.runs, id);
  cpSync(from, to, { recursive: true, force: true });
  const status = readStatus(to);
  if (status) writeStatus(to, { ...status, worktree: ctx.root });
}

export async function runParallel(ctx: Context, options: ParallelOptions): Promise<void> {
  const { limit, choice, retries, rerun, handoff } = options;
  const { git } = ctx;
  const { main: mainBranch, mode } = ctx.config.git;
  const p = painter(useColor());
  const outcomes = new Map<string, Outcome>();
  if (mode !== 'merge' && releasesInRun(ctx.config) && ctx.config.version.source !== 'none') {
    ctx.log(p.warn(`git.mode is "${mode}" with releases made during the run: the branches will all take the same version. Set release.when to "after-merge".`));
  }
  await withReleaseLock(ctx, () => {
    if (git('branch', '--show-current') === mainBranch && git('status', '--porcelain')) commitTicketEdits(ctx);
    const files = new Map((options.ids ?? []).map((id) => [id, ticketFilesOf(ctx, id)]));
    bringMainUpToDate(ctx);
    const moved = renumberClashes(ctx);
    // What was asked for keeps meaning the same ticket.
    if (options.ids) options = { ...options, ids: options.ids.map((id) => (files.get(id)!.length === 1 && moved.get(files.get(id)![0]!)) || id) };
    const unsure = options.ids?.find((id) => files.get(id) && files.get(id)!.length > 1);
    if (unsure) throw new Error(`Two tickets were ${unsure}, so it is not clear which one to run. See their numbers now with ${ctx.commands.tickets} list, then run the one you mean.`);
  });
  try {
    git('cat-file', '-e', `${mainRef(ctx)}:${CONFIG_FILE}`);
  } catch {
    throw new Error(`${CONFIG_FILE} is not committed on ${mainBranch}, so a worktree would not have it. Commit it, then rerun.`);
  }

  const queue = candidates(ctx, options, outcomes);
  const all = loadTickets(ctx);
  /** Landed: closed on main, so a new worktree holds its work. */
  const landed = (id: string) => {
    const ticket = all.find((other) => other.id === id);
    const onMain = ticket && ticketAt(ctx, mainRef(ctx), ticket);
    return onMain !== undefined && isClosed(ctx, onMain);
  };

  let interrupted = false;
  const children = new Set<ChildProcess>();
  const signal = (name: NodeJS.Signals) => {
    for (const { pid, exitCode, signalCode } of children) {
      if (pid === undefined || exitCode !== null || signalCode !== null) continue;
      try { process.kill(-pid, name); } catch { /* gone */ }
    }
  };
  let killTimer: NodeJS.Timeout | undefined;
  const interrupt = () => {
    if (interrupted) return signal('SIGKILL');
    interrupted = true;
    ctx.log(p.warn('Stopping the running tickets; their worktrees keep the work.'));
    signal('SIGINT');
    killTimer = setTimeout(() => signal('SIGKILL'), STOP_GRACE_MS);
  };
  process.on('SIGINT', interrupt).on('SIGTERM', interrupt);
  const track = (child: ChildProcess) => {
    children.add(child);
    child.once('close', () => children.delete(child));
  };

  // Agents that ran out of usage, until their reset in epoch seconds (null: not known, so for the whole run).
  const limited = new Map<string, number | null>();
  const agentOf = (ticket: Ticket) => {
    const branch = Object.keys(ctx.providers).find((provider) => git('branch', '--list', `${provider}/${ticket.id}`));
    return agentFor(agentSettings(ctx), ticket.recommended, choice, branch);
  };
  const isOut = (agent: string) => {
    const until = limited.get(agent);
    return until !== undefined && (until === null || until * 1000 > Date.now());
  };
  /** Why no ticket should start on this ticket's agent now. */
  const outOfUsage = (ticket: Ticket) => {
    if (!limited.size) return undefined;
    const agent = agentOf(ticket).provider.id;
    if (!isOut(agent)) return undefined;
    const until = limited.get(agent)!;
    return `${agent} is out of usage${until === null ? '' : ` until ${resetTime(until)}`}`;
  };
  /** The next agent of `agents.limits.handoff` that is installed and not out of usage itself. */
  const standIn = (tried?: ReadonlySet<string>): Handoff | undefined => {
    const provider = ctx.config.agents.limits.handoff.find((id) => !isOut(id) && !tried?.has(id) && isInstalled(ctx.providers[id]!, ctx.env));
    return provider && { provider };
  };

  async function runOne(ticket: Ticket, first?: Handoff): Promise<Outcome> {
    const { id } = ticket;
    const say = (line: string) => ctx.log(`${p.dim(`[${id}]`)} ${line}`);
    let lock: Lock | undefined;
    let ports: RunPorts | undefined;
    let dir: string | undefined;
    try {
      lock = lockTicket(ctx, id);
      ports = takePorts(ctx);
      const preferred = join(dirname(worktreeDir(ctx.root)), `ticket-${id}`);
      ensureIgnored(ctx, dirname(preferred));
      const tree = ensureBatchWorktree(git, preferred, git('rev-parse', mainRef(ctx)), id, Object.keys(ctx.providers).map((provider) => `${provider}/${id}`));
      dir = tree.dir;
      say(`${tree.reused ? 'Resuming in' : 'Created'} ${dir}.`);
      await installOnce(ctx, dir, { ...ctx.env, ...ports.env }, say, track);
      if (interrupted) return { state: 'interrupted', detail: `stopped before it started; ${dir} is kept` };
      // Under the lock, so main, its version and its tags are read between releases, not during one.
      // With a handoff the child renames the branch itself, so it knows whom it takes over from.
      let branch = await withReleaseLock(ctx, () => branchInWorktree(ctx, tree.dir, ticket, first ? {} : choice));
      const tried = new Set<string>();
      for (let handoff = first; ;) {
        const args = [...process.execArgv, CLI_PATH, 'run', '--once', '--retries', String(retries)];
        if (handoff) args.push('--handoff', formatSpec({ agent: handoff.provider, model: handoff.model ?? '', effort: handoff.effort ?? '' }));
        else {
          if (choice.provider) args.push('--provider', choice.provider);
          if (choice.model) args.push('--model', choice.model);
          if (choice.effort) args.push('--effort', choice.effort);
        }
        if (rerun) args.push('--rerun');
        if (ctx.config.agents.limits.wait) args.push('--wait');
        const child = spawn(process.execPath, args, {
          cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
          env: { ...ctx.env, ...ports.env, [WORKTREE_ENV]: '1', [PARALLEL_ENV]: '1', [LOCKS_ENV]: `${lock.name}:${lock.token}` },
        });
        track(child);
        let why = '';
        let out: string | undefined;
        const code = await lines(child, (line) => {
          if (line.startsWith(STOPPED_MARK)) why = line.slice(STOPPED_MARK.length);
          else if (line.startsWith(LIMITED_MARK)) {
            const [agent, resetsAt] = line.slice(LIMITED_MARK.length).split(' ');
            limited.set(out = agent!, Number(resetsAt) || null);
          } else say(line);
        });
        keepRecords(ctx, dir, id);
        const now = gitIn(dir)('branch', '--show-current');
        if (now.endsWith(`/${id}`)) branch = now;
        else if (handoff && !now) branch = `${handoff.provider}/${id}`;
        if (out) tried.add(out);
        const next = code !== 0 && !interrupted && out ? standIn(tried) : undefined;
        if (next) {
          say(p.warn(`${out} is out of usage; handing ${id} to ${next.provider}.`));
          handoff = next;
          continue;
        }
        const kept = `; ${dir} is kept on ${branch}`;
        if (interrupted) return { state: 'interrupted', detail: `stopped${kept}` };
        if (code === 4) return { state: 'taken', detail: why };
        if (code !== 0) return { state: 'stopped', code, detail: `${why || `the runner ended with ${code ?? 'a signal'}`}${kept}` };
        return settle(ticket, dir, branch);
      }
    } catch (error) {
      if (error instanceof Taken) return { state: 'taken', detail: error.message };
      say(p.fail((error as Error).message));
      return { state: interrupted ? 'interrupted' : 'stopped', detail: `${(error as Error).message.split('\n')[0]}${dir && existsSync(dir) ? `; see ${dir}` : ''}` };
    } finally {
      ports?.release();
      lock?.release();
    }
  }

  /** After a child that ended well: say where the work is and drop the worktree when nothing is left in it. */
  function settle(ticket: Ticket, dir: string, branch: string): Outcome {
    const merged = isBasedOn(git, git('rev-parse', `refs/heads/${branch}`), git('rev-parse', mainRef(ctx)));
    const onBranch = ticketAt(ctx, `refs/heads/${branch}`, ticket);
    if (onBranch?.status === vocabulary(ctx.config).status.needsHuman) return { state: 'needs you', detail: `${asks(ctx, onBranch)}; ${dir} is kept on ${branch}` };
    const after = ticketAt(ctx, mode === 'merge' ? mainRef(ctx) : `refs/heads/${branch}`, ticket);
    const done = after !== undefined && isClosed(ctx, after) && (mode !== 'merge' || merged);
    if (!done) return { state: 'waiting', detail: `not finished (it waits for a person); ${dir} is kept on ${branch}` };
    let note = '';
    try {
      const inside = gitIn(dir);
      inside('switch', '--quiet', '--detach');
      if (mode === 'merge') git('branch', '-D', branch);
      removeWorktree(git, dir);
    } catch (error) {
      note = `; ${(error as Error).message.split('\n')[0]}`;
    }
    if (mode !== 'merge') return { state: 'finished', detail: `finished on ${branch}${note}` };
    if (!releasesInRun(ctx.config)) return { state: 'merged', detail: `merged into ${mainBranch}; release it with ${ctx.commands.tickets} release${note}` };
    return { state: 'released', detail: `released${after.version ? ` as ${after.version}` : ''}${note}` };
  }

  const running = new Map<string, Promise<void>>();
  const pending = [...queue];
  const files = new Map(queue.map((ticket) => [ticket.id, sharedFiles(ctx, ticket)]));
  /** What each waiting ticket was last said to wait for. */
  const held = new Map<string, string>();
  const hold = (ticket: Ticket, other: Clash, said: string) => {
    if (held.get(ticket.id) === other.id) return;
    held.set(ticket.id, other.id);
    ctx.log(p.dim(said));
    showWait(ctx, ticket.id, agentOf(ticket), other);
  };
  const letGo = (id: string) => { if (held.delete(id)) endWait(ctx, id); };
  /** A running ticket that starts from the same file: side by side they would conflict, one after the other they don't. */
  const clash = (ticket: Ticket) => (mode !== 'merge' ? undefined
    : [...running.keys()].flatMap((id) => files.get(ticket.id)!.filter((path) => files.get(id)!.includes(path)).map((path) => ({ id, path })))[0]);
  try {
    for (;;) {
      let lookAgain = false;
      for (const ticket of [...pending]) {
        if (interrupted || running.size >= limit) break;
        if ((ticket.dependsOn ?? []).some((id) => !landed(id))) continue;
        const instead = handoff ?? (outOfUsage(ticket) ? standIn() : undefined);
        if (!instead && outOfUsage(ticket)) continue;
        const other = clash(ticket);
        if (other) {
          hold(ticket, other, `${ticket.id} waits for ${other.id}: both start from ${other.path}.`);
          continue;
        }
        // One process at a time looks and takes a ticket, so two that clash cannot both start.
        const turn = tryLock(locksDir(ctx), 'starts');
        if ('holder' in turn) {
          lookAgain = true;
          continue;
        }
        try {
          const far = mode === 'merge' ? clashElsewhere(ctx, files.get(ticket.id)!, new Set(running.keys()), (one) => sharedFiles(ctx, one)) : undefined;
          if (far) {
            lookAgain = true;
            hold(ticket, far, `${ticket.id} waits for ${far.id}, which another run is building: both change ${far.path}.`);
            continue;
          }
          letGo(ticket.id);
          pending.splice(pending.indexOf(ticket), 1);
          // It takes the ticket's lock before its first pause, so while this process still has the turn.
          running.set(ticket.id, runOne(ticket, instead).then((outcome) => {
            outcomes.set(ticket.id, outcome);
            running.delete(ticket.id);
          }));
        } finally {
          turn.release();
        }
      }
      if (!running.size && !lookAgain) break;
      await Promise.race([...running.values(), ...lookAgain ? [sleep(LOOK_AGAIN_MS)] : []]);
    }
  } finally {
    for (const id of [...held.keys()]) letGo(id);
    process.off('SIGINT', interrupt).off('SIGTERM', interrupt);
    clearTimeout(killTimer);
  }
  for (const ticket of pending) {
    const waits = (ticket.dependsOn ?? []).filter((id) => !landed(id));
    const why = waits.length ? `waits on ${waits.join(', ')}, which did not reach ${mainBranch}` : outOfUsage(ticket);
    outcomes.set(ticket.id, { state: 'not run', detail: interrupted ? 'stopped before its turn' : why ?? 'was not started' });
  }

  if (!outcomes.size) {
    ctx.log('No matching tickets in progress, ready, or in the backlog.');
    return;
  }
  ctx.log(`\n${p.bold('Parallel run')}`);
  for (const [id, { state, detail }] of [...outcomes].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))) {
    ctx.log((FINE.has(state) ? p.ok : p.fail)(`  ${id}  ${state}: ${detail}`));
  }
  const unfinished = [...outcomes].filter(([, { state }]) => !FINE.has(state)).map(([id]) => id);
  if (interrupted) throw new Interrupted(`Interrupted. Rerun the same command to resume ${unfinished.join(', ')}.`);
  if (unfinished.length) {
    const error = new Error(`Not finished: ${unfinished.join(', ')}. The summary above says why.`);
    // The exit codes of the other runs: 3 when the budget stopped one, 2 when nothing failed and what is missing
    // is a person or an agent's usage.
    const all = [...outcomes.values()];
    const outside = ({ state, code }: Outcome) => state === 'needs you' || code === 2;
    const exitCode = all.some(({ code }) => code === 3) ? 3
      : all.some(outside) && all.every((one) => outside(one) || FINE.has(one.state) || one.state === 'not run') ? 2 : undefined;
    throw exitCode ? Object.assign(error, { exitCode }) : error;
  }
}
