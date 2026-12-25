/**
 * What to do with a ticket's existing branches before a run starts from the main branch, and how to keep
 * main up to date with the remote.
 *
 * A ticket can already have merged branches, one holding unfinished work, or work left on an older
 * base commit. The runner decides here, before any agent time is spent.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { versionSourceFor } from '../release/versionSources.ts';
import { writeBoard } from '../tickets/board.ts';
import { mergeTicket } from '../tickets/settle.ts';
import { vocabulary } from '../tickets/schema.ts';
import { gitIn, gitRawIn, type Git } from './git.ts';
import { operationInProgress, worktreeOf } from './rebase.ts';

export type { Git } from './git.ts';
export const mainRef = (ctx: Context) => `refs/heads/${ctx.config.git.main}`;
const remoteMain = (ctx: Context) => `refs/remotes/${ctx.config.git.remote}/${ctx.config.git.main}`;

export function hasRemote(ctx: Context): boolean {
  try {
    ctx.git('remote', 'get-url', ctx.config.git.remote);
    return true;
  } catch {
    return false;
  }
}

export type TicketBranch = {
  /** `<provider>/<ticket id>` */
  name: string;
  provider: string;
  /** Commits on the branch that main doesn't have. */
  ahead: number;
  /** The branch starts from the current main commit. */
  onMain: boolean;
  /** A managed worktree has uncommitted changes on this branch. */
  uncommitted?: boolean;
};

export type BranchPlan =
  | { action: 'create'; branch: string; replaces: boolean }
  /** `behind`: the work sits on an older main, and the run rebases it first. */
  | { action: 'resume'; branch: string; provider: string; behind: boolean }
  | { action: 'stop'; message: string };

/** The ticket's `<provider>/<id>` branches as they stand against main. */
export function readTicketBranches(git: Git, providers: string[], id: string, main: string): TicketBranch[] {
  // One listing for all of them: the board asks this of every ticket, and remembers the answer.
  const tips = new Map(git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n').map((line) => line.split(' ') as [string, string]));
  return providers.flatMap((provider) => {
    const name = `${provider}/${id}`;
    const tip = tips.get(`refs/heads/${name}`);
    if (!tip) return [];
    const ahead = Number(git('rev-list', '--count', `${main}..${tip}`));
    const onMain = git('merge-base', main, tip) === main;
    return [{ name, provider, ahead, onMain }];
  });
}

/**
 * Pick the branch for a run that starts on main. `target` is the branch the chosen provider would use,
 * and `requested` is a provider named on the command line, if any.
 */
export function planTicketBranch(ctx: Context, branches: TicketBranch[], target: string, requested?: string): BranchPlan {
  const live = branches.filter(({ ahead, uncommitted }) => ahead > 0 || uncommitted);
  if (live.length > 1) {
    return {
      action: 'stop',
      message: `Several branches hold unmerged work for this ticket: ${live.map(({ name, ahead, uncommitted }) => `${name} (${ahead} commits${uncommitted ? ' and uncommitted changes' : ''})`).join(', ')}. `
        + `Keep one and delete the others (git branch -D <branch>), then rerun.`,
    };
  }
  const [work] = live;
  if (work) {
    if (requested && requested !== work.provider) {
      return { action: 'stop', message: `${work.name} belongs to ${work.provider}. Rerun with --provider ${work.provider}, hand it over (${ctx.commands.run} --handoff ${requested}), or delete the branch (git branch -D ${work.name}) to start ${requested} from ${ctx.config.git.main}.` };
    }
    return { action: 'resume', branch: work.name, provider: work.provider, behind: !work.onMain };
  }
  return { action: 'create', branch: target, replaces: branches.some(({ name }) => name === target) };
}

/** The branch tip is the main commit or builds on it, so a run (or a handed-over branch with commits) can continue from it. */
export function isBasedOn(git: Git, main: string, tip: string): boolean {
  try {
    git('merge-base', '--is-ancestor', main, tip);
    return true;
  } catch {
    return false;
  }
}

export type MainSync =
  /** Main already holds everything on the remote, or the remote can't be reached (the push will say so). */
  | { action: 'current' | 'offline' }
  | { action: 'fast-forward'; commits: number }
  /** Main had commits of its own too: the remote's are merged in, so the release push still fast-forwards. */
  | { action: 'merged'; commits: number; ahead: number }
  | { action: 'stop'; message: string };

function isAncestor(git: Git, a: string, b: string): boolean {
  try {
    git('merge-base', '--is-ancestor', a, b);
    return true;
  } catch {
    return false;
  }
}

/** A conflict message, saying so when both sides released: their version numbers clash, which needs a person. */
function conflictMessage(ctx: Context, theirs: string, paths: string[], how: string): string {
  const { git } = ctx;
  const { main: mainBranch, remote } = ctx.config.git;
  const { source } = ctx.config.version;
  const both = `${mainBranch} and ${remote}/${mainBranch} both changed ${paths.join(', ') || 'the same files'}.`;
  if (source === 'none' || !paths.includes(source)) return `${both} ${how}, then rerun.`;
  const at = (ref: string) => versionSourceFor(source).read(git('show', `${ref}:${source}`));
  return `${both} Both released without the other (${mainBranch} is at ${at(mainRef(ctx))}, ${remote}/${mainBranch} at ${at(theirs)}), so their version numbers clash. `
    + `${how}, keeping ${remote}'s releases and numbering ${mainBranch}'s unpushed ones after them (with their tags), then rerun.`;
}

/** Conflicting or blocking paths from a failed merge's output, for the message. */
function pathsIn(error: unknown): string[] {
  const { stdout = '', stderr = '' } = error as { stdout?: string | Buffer; stderr?: string | Buffer };
  const text = `${stdout}\n${stderr}`;
  const paths = [...text.matchAll(/^(?:CONFLICT \([^)]*\): .* in |\t)(\S+)$/gm)].map((match) => match[1]!);
  return [...new Set(paths)].slice(0, 6);
}

/** Put together the tickets a merge in `dir` stopped on, field by field. False when anything but them and the board clashes, or a person has to choose. */
export function settleTicketFiles(ctx: Context, dir: string, there: Git): boolean {
  const { board, tickets } = ctx.config.paths;
  const { filePattern, status } = vocabulary(ctx.config);
  const closed = (copy: Record<string, unknown>) => copy.status === status.done || copy.status === status.wontfix;
  const clashes = there('diff', '--name-only', '--diff-filter=U').split('\n').filter((path) => path && path !== board);
  if (clashes.some((path) => !path.startsWith(`${tickets}/`) || !filePattern.test(path.slice(tickets.length + 1)))) return false;
  try {
    for (const path of clashes) {
      // Stages of the index: what both came from, ours, theirs. One that is missing (a file deleted or added twice) throws.
      const [base, ours, theirs] = [1, 2, 3].map((stage) => JSON.parse(there('show', `:${stage}:${path}`)) as Record<string, unknown>);
      const merged = mergeTicket(base!, ours!, theirs!, closed);
      if (!merged) return false;
      writeFileSync(join(dir, path), `${JSON.stringify(merged, null, 2)}\n`);
      there('add', '--', path);
    }
    return true;
  } catch {
    return false;
  }
}

/** End a merge that stopped on tickets or the generated board alone. False otherwise; the caller then takes the merge back. */
function settleTickets(ctx: Context, dir: string, there: Git): boolean {
  const { board } = ctx.config.paths;
  if (!operationInProgress(there, dir) || !settleTicketFiles(ctx, dir, there)) return false;
  try {
    // Reads every ticket, so one that is not valid stops here.
    writeBoard({ ...ctx, root: dir, git: gitIn(dir), gitRaw: gitRawIn(dir) });
    there('add', '--', board);
    there('commit', '--quiet', '--no-edit');
    return true;
  } catch {
    return false;
  }
}

/** The same where main is not checked out: in a checkout of its own that is gone afterwards. Returns the merge commit. */
function settleApart(ctx: Context, ours: string, theirs: string, message: string): string | undefined {
  const dir = join(mkdtempSync(join(tmpdir(), 'factory-merge-')), 'main');
  const there: Git = (...args) => ctx.git('-C', dir, ...args);
  try {
    ctx.git('worktree', 'add', '--quiet', '--detach', dir, ours);
    try {
      there('merge', '--quiet', '--no-ff', '--no-edit', '-m', message, theirs);
    } catch {
      if (!settleTickets(ctx, dir, there)) return undefined;
    }
    return there('rev-parse', 'HEAD');
  } catch {
    return undefined;
  } finally {
    try { ctx.git('worktree', 'remove', '--force', dir); } catch { /* Never made. */ }
    rmSync(join(dir, '..'), { recursive: true, force: true });
  }
}

/**
 * Bring main up to date with the remote before a run, so the release push can't be rejected.
 * Behind only: fast-forward. Diverged (ticket bookkeeping committed on main while another run pushed):
 * merge the remote in. Works whether main is checked out here, in another worktree, or nowhere.
 * A clash in the generated board or between fields of a ticket is settled here. Stops only on what needs a person:
 * any other conflict, a Git operation in progress, or local changes in main's checkout that the update would overwrite.
 */
export function syncMain(ctx: Context): MainSync {
  const { git } = ctx;
  const { main: mainBranch, remote } = ctx.config.git;
  if (!hasRemote(ctx)) return { action: 'current' };
  try {
    git('fetch', '--quiet', remote, `+refs/heads/${mainBranch}:${remoteMain(ctx)}`);
  } catch {
    return { action: 'offline' };
  }
  const before = git('rev-parse', mainRef(ctx));
  const theirs = git('rev-parse', remoteMain(ctx));
  if (isAncestor(git, theirs, before)) return { action: 'current' };
  const commits = Number(git('rev-list', '--count', `${before}..${theirs}`));
  const ahead = Number(git('rev-list', '--count', `${theirs}..${before}`));
  const message = `Merge ${remote}/${mainBranch} into ${mainBranch}`;
  const dir = worktreeOf(git, mainBranch);
  if (dir) {
    const there: Git = (...args) => git('-C', dir, ...args);
    const busy = operationInProgress(there, dir);
    if (busy) return { action: 'stop', message: `Can't update ${mainBranch} from ${remote}: ${busy}` };
    try {
      if (ahead) there('merge', '--quiet', '--no-ff', '--no-edit', '-m', message, theirs);
      else there('merge', '--quiet', '--ff-only', theirs);
    } catch (error) {
      const paths = pathsIn(error);
      if (operationInProgress(there, dir)) {
        if (settleTickets(ctx, dir, there)) return { action: 'merged', commits, ahead };
        there('merge', '--abort');
        return { action: 'stop', message: conflictMessage(ctx, theirs, paths, `Merge them by hand (cd ${dir} && git merge ${remote}/${mainBranch})`) };
      }
      return { action: 'stop', message: `Can't update ${mainBranch} in ${dir}: its uncommitted changes${paths.length ? ` to ${paths.join(', ')}` : ''} would be overwritten. Commit them, then rerun.` };
    }
  } else if (ahead) {
    let merged: string;
    try {
      const tree = git('merge-tree', '--write-tree', '--name-only', '--no-messages', before, theirs).split('\n')[0]!;
      merged = git('commit-tree', tree, '-p', before, '-p', theirs, '-m', message);
    } catch (error) {
      const settled = settleApart(ctx, before, theirs, message);
      if (settled) {
        git('update-ref', mainRef(ctx), settled, before);
        return { action: 'merged', commits, ahead };
      }
      const paths = ((error as { stdout?: string }).stdout ?? '').split('\n').slice(1).filter(Boolean).slice(0, 6);
      return { action: 'stop', message: conflictMessage(ctx, theirs, paths, `Check out ${mainBranch} and merge them by hand (git merge ${remote}/${mainBranch})`) };
    }
    git('update-ref', mainRef(ctx), merged, before);
  } else {
    git('update-ref', mainRef(ctx), theirs, before);
  }
  return ahead ? { action: 'merged', commits, ahead } : { action: 'fast-forward', commits };
}

/** One line for the run's log, or nothing when main didn't move. */
export function describeSync(ctx: Context, sync: MainSync): string | undefined {
  const { main: mainBranch, remote } = ctx.config.git;
  if (sync.action === 'offline') return `Couldn't reach ${remote}; running from ${mainBranch} as it is.`;
  if (sync.action === 'fast-forward') return `Fast-forwarded ${mainBranch} by ${sync.commits} commit${sync.commits === 1 ? '' : 's'} from ${remote}.`;
  if (sync.action === 'merged') return `Merged ${sync.commits} commit${sync.commits === 1 ? '' : 's'} from ${remote}/${mainBranch} into ${mainBranch} (which had ${sync.ahead} of its own).`;
  return undefined;
}

/** Why a run from main can't start, or nothing. Checked before the agent runs, after `syncMain`. */
export function mainProblems(ctx: Context, nextTag: string): string[] {
  const { git } = ctx;
  const problems: string[] = [];
  if (git('tag', '--list', nextTag)) {
    problems.push(`Tag ${nextTag} already exists, so the next release would clash. Check that ${ctx.config.git.main}'s ${ctx.config.version.source} version matches its newest tag.`);
  }
  return problems;
}

/** The changed paths in `git status --porcelain` output (the new path for a rename). */
export function changedPaths(porcelain: string): string[] {
  return porcelain.split('\n').filter((line) => line.length > 3).map((line) => {
    const path = line.slice(3);
    const arrow = path.indexOf(' -> ');
    return arrow < 0 ? path : path.slice(arrow + 4);
  });
}

const ticketFileId = (ctx: Context, path: string) => {
  const { tickets } = ctx.config.paths;
  if (!path.startsWith(`${tickets}/`)) return undefined;
  return new RegExp(`^(${vocabulary(ctx.config).prefix}\\d+)[^/]*\\.json$`).exec(path.slice(tickets.length + 1))?.[1];
};

/** Ticket bookkeeping: ticket JSON files and the generated board. */
export const isTicketEdit = (ctx: Context, path: string) => path === ctx.config.paths.board || ticketFileId(ctx, path) !== undefined;

/** A commit subject naming the tickets that changed, for bookkeeping committed on main. */
export function ticketCommitSubject(ctx: Context, paths: string[]): string {
  const ids = [...new Set(paths.map((path) => ticketFileId(ctx, path)).filter(Boolean))];
  return `Tickets: ${ids.length ? ids.join(', ') : 'board'}`;
}
