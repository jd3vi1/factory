/**
 * Bringing a ticket branch that sits on an older main up to date, so a resumed run doesn't stop on it.
 *
 * Uncommitted work is set aside in a WIP commit (never `git stash`: the stash stack is shared by every
 * worktree), rebased with the branch, and put back uncommitted. The runner's own release bookkeeping
 * (the version bump, the log entry and archive moves, the generated board) would clash with main's
 * newer copy, so it is taken out first and redone on top of the new main. A conflict aborts the rebase
 * and puts the branch and its uncommitted work back exactly as they were.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { lockFilesFor, lockWithVersion, writeVersion } from '../release/lockFiles.ts';
import { addedLogEntries, archiveLog, insertLogEntries, logSettings, logVersion, renameLogEntry } from '../release/log.ts';
import { nextPatch, versionSourceFor } from '../release/versionSources.ts';
import { releasesInRun } from '../release/when.ts';
import type { Git } from './git.ts';

export const WIP_SUBJECT = 'WIP: factory run rebase (put back uncommitted automatically)';

export type RebaseResult =
  | { action: 'rebased'; worktree: string; commits: number; keptChanges: boolean; version?: string; conflicts?: string[] }
  | { action: 'stop'; message: string };

/** The worktree that has `branch` checked out, if any. */
export function worktreeOf(git: Git, branch: string): string | undefined {
  const blocks = git('worktree', 'list', '--porcelain').split(/\n\n+/);
  const block = blocks.find((lines) => lines.split('\n').includes(`branch refs/heads/${branch}`));
  return block?.split('\n').find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
}

function gitPathIn(git: Git, dir: string, name: string): string {
  const path = git('rev-parse', '--git-path', name);
  return isAbsolute(path) ? path : resolve(dir, path);
}

/** Why a checkout can't be moved now (a rebase, merge, cherry-pick or revert in progress), or nothing. */
export function operationInProgress(git: Git, dir: string): string | undefined {
  const busy = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].find((name) => existsSync(gitPathIn(git, dir, name)));
  return busy && `${dir} has a Git operation in progress (${busy}). Finish or abort it, then rerun.`;
}

export const PARK_SUBJECT = 'WIP: parked by factory run (put back uncommitted when the ticket resumes)';

export type ParkResult = { action: 'parked'; keptChanges: boolean } | { action: 'stop'; message: string };

/**
 * Leave the ticket branch checked out here for main, so another ticket can run in this checkout.
 * Uncommitted work, untracked files included, is committed on the branch with a marked subject (not
 * stashed: the stash stack is shared by every worktree) and put back by `unparkBranch` on resume.
 * New, untracked ticket files in `carry` stay in the checkout for main's ticket queue.
 */
export function parkBranch(ctx: Context, branch: string, carry: string[] = []): ParkResult {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const dir = git('rev-parse', '--show-toplevel');
  const busy = operationInProgress(git, dir);
  if (busy) return { action: 'stop', message: busy };
  const elsewhere = worktreeOf(git, mainBranch);
  if (elsewhere) return { action: 'stop', message: `${mainBranch} is checked out in ${elsewhere}. Run the ticket from there (cd ${elsewhere} && ${ctx.commands.run} …).` };
  let keptChanges = false;
  let index: string | undefined;
  if (git('status', '--porcelain', '--untracked-files=all') !== '') {
    try {
      index = git('write-tree');
      git('add', '-A', '--', '.', ...carry.map((path) => `:(top,literal,exclude)${path}`));
      if (git('diff', '--cached', '--name-only')) {
        git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', PARK_SUBJECT);
        keptChanges = true;
      }
    } catch (error) {
      if (index) git('read-tree', index);
      return { action: 'stop', message: `Could not set ${branch}'s uncommitted work aside (${(error as Error).message.split('\n')[0]}). Commit it yourself, then rerun.` };
    }
  }
  try {
    git('switch', '--quiet', mainBranch);
  } catch (error) {
    if (keptChanges) git('reset', '--quiet', '--soft', 'HEAD~1');
    if (index) git('read-tree', index);
    return { action: 'stop', message: `Could not switch from ${branch} to ${mainBranch} (${(error as Error).message.split('\n')[0]}). ${branch} was left as it was.` };
  }
  return { action: 'parked', keptChanges };
}

/** Undo a parking commit at the tip of the checked-out branch, so its work is uncommitted again. */
export function unparkBranch(git: Git): boolean {
  if (git('show', '-s', '--format=%s', 'HEAD') !== PARK_SUBJECT) return false;
  git('reset', '--quiet', 'HEAD~1');
  return true;
}

/**
 * What the branch changed in the runner's bookkeeping files (against where it left main), kept so it
 * can be redone on the new main. `clean` lists the files whose branch changes are fully captured here,
 * so a conflict in them is safe to settle with main's copy.
 */
type Bookkeeping = { bumped?: string; entries: string[]; clean: Set<string> };

type Show = (ref: string, path: string) => string | undefined;

/**
 * Read what the branch changed in the bookkeeping files, committed or not, and put any uncommitted
 * change back to HEAD's copy so it can't clash with main's. A file that holds anything beyond the
 * runner's own edits is not `clean`: a conflict in it stops the rebase.
 */
/** The files the runner writes itself, so a conflict in them can be settled without a person. */
function bookkeepingPaths(ctx: Context) {
  // With releases after the merge the runner writes neither version nor log, so changes to them are real work.
  const own = releasesInRun(ctx.config);
  const source = !own || ctx.config.version.source === 'none' ? undefined : ctx.config.version.source;
  return { source, log: own ? logSettings(ctx.config) : undefined, board: ctx.config.paths.board };
}

function setBookkeepingAside(ctx: Context, dir: string, show: Show, base: string): Bookkeeping {
  const { source, log: settings, board } = bookkeepingPaths(ctx);
  const file = (path: string) => join(dir, path);
  const read = (path: string) => (existsSync(file(path)) ? readFileSync(file(path), 'utf8') : undefined);
  const kept: Bookkeeping = { entries: [], clean: new Set() };

  if (source) {
    const [pkg, basePkg] = [read(source), show(base, source)];
    if (pkg !== undefined && basePkg !== undefined) {
      const [version, baseVersion] = [versionSourceFor(source).read(pkg), versionSourceFor(source).read(basePkg)];
      if (version !== baseVersion && versionSourceFor(source).write(basePkg, version) === pkg) kept.bumped = version;
      if (pkg === basePkg || kept.bumped) kept.clean.add(source);
      for (const path of kept.bumped ? lockFilesFor(source) : []) {
        const baseLock = show(base, path);
        if (baseLock !== undefined && read(path) === lockWithVersion(path, baseLock, version, basePkg)) kept.clean.add(path);
      }
    }
  }

  if (settings) {
    const archivePath = settings.archivePath;
    const [log, archive] = [read(settings.path), (archivePath && read(archivePath)) || ''];
    const [baseLog, baseArchive] = [show(base, settings.path), (archivePath && show(base, archivePath)) || ''];
    const clean = () => {
      kept.clean.add(settings.path);
      if (archivePath) kept.clean.add(archivePath);
    };
    if (log !== undefined && baseLog !== undefined) {
      if (log === baseLog && archive === baseArchive) clean();
      else {
        const entries = addedLogEntries(settings, log, baseLog, baseArchive);
        const redone = archiveLog(settings, insertLogEntries(settings, baseLog, entries, logVersion(settings, log)), baseArchive);
        if (entries.length && redone.progress === log && redone.archive === archive) {
          kept.entries = entries;
          clean();
        }
      }
    }
  }
  kept.clean.add(board); // Generated from the tickets; the runner writes it again after the rebase.

  for (const path of kept.clean) {
    const head = show('HEAD', path);
    if (head !== undefined && read(path) !== undefined && read(path) !== head) writeFileSync(file(path), head);
  }
  return kept;
}

/** Give the rebased tree main's copy of the bookkeeping files, committing it when the branch's copy differed. */
function takeMainsBookkeeping(ctx: Context, gw: Git, dir: string, show: Show, main: string, kept: Bookkeeping): void {
  const taken: string[] = [];
  for (const path of kept.clean) {
    const theirs = show(main, path);
    if (theirs === undefined) continue;
    const mine = existsSync(join(dir, path)) ? readFileSync(join(dir, path), 'utf8') : undefined;
    if (mine !== theirs) { writeFileSync(join(dir, path), theirs); taken.push(path); }
  }
  const differs = taken.length ? gw('diff', '--name-only', 'HEAD', '--', ...taken).split('\n').filter(Boolean) : [];
  if (differs.length) gw('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', `Release bookkeeping: take ${ctx.config.git.main}'s copy (the runner redoes this ticket's on top)`, '--', ...differs);
}

/** Redo the bookkeeping on the rebased tree: the version and log entry move past the new main's. */
function redoBookkeeping(ctx: Context, dir: string, kept: Bookkeeping): string | undefined {
  const { source, log: settings } = bookkeepingPaths(ctx);
  const file = (path: string) => join(dir, path);
  let version: string | undefined;
  if (source && kept.bumped) {
    const pkg = readFileSync(file(source), 'utf8');
    version = nextPatch(versionSourceFor(source).read(pkg));
    writeVersion(dir, source, version);
  }
  const [first, ...rest] = kept.entries;
  if (settings && first !== undefined) {
    const bumpedEntry = version !== undefined && first.startsWith(`### ${kept.bumped} `);
    const entries = [bumpedEntry && version ? renameLogEntry(first, version) : first, ...rest];
    const archivePath = settings.archivePath && file(settings.archivePath);
    const archived = archiveLog(
      settings,
      insertLogEntries(settings, readFileSync(file(settings.path), 'utf8'), entries, bumpedEntry ? version : undefined),
      archivePath && existsSync(archivePath) ? readFileSync(archivePath, 'utf8') : '',
    );
    writeFileSync(file(settings.path), archived.progress);
    if (archivePath && archived.moved) writeFileSync(archivePath, archived.archive);
  }
  return version;
}

/** Where a branch is kept as it was before its conflicts were given to an agent. */
export const beforeConflict = (branch: string) => `refs/factory/before-conflict/${branch}`;

/** HEAD merged with `main` as a tree, with markers where they conflict. Undefined where Git is older than 2.38. */
function mergedTree(gw: Git, main: string): string | undefined {
  let said: string;
  try {
    said = gw('merge-tree', '--write-tree', '--name-only', main, 'HEAD');
  } catch (error) {
    said = String((error as { stdout?: unknown }).stdout ?? ''); // It exits 1 on a conflict.
  }
  return /^[0-9a-f]{40,64}(?=\s|$)/.exec(said)?.[0];
}

/**
 * Rebase `branch` onto `main` (a commit) in the worktree that has it checked out, keeping its
 * uncommitted work. Stops, changing nothing, when it can't: not checked out, another operation in
 * progress, or a conflict (listing the files and the command to rebase by hand). With `leaveConflicts` a conflict
 * is left in the files for an agent instead, and the branch as it was is kept under `beforeConflict`.
 */
export function rebaseOntoMain(ctx: Context, branch: string, main: string, { leaveConflicts = false } = {}): RebaseResult {
  const { git } = ctx;
  const { main: mainBranch } = ctx.config.git;
  const dir = worktreeOf(git, branch);
  if (!dir) return { action: 'stop', message: `${branch} is behind ${mainBranch} and isn't checked out anywhere. Switch to it (git switch ${branch}) and rerun.` };
  const gw: Git = (...args) => git('-C', dir, ...args);
  const manual = `git -C ${dir} rebase ${mainBranch}`;

  const gitPath = (name: string) => gitPathIn(gw, dir, name);
  const busy = operationInProgress(gw, dir);
  if (busy) return { action: 'stop', message: busy };

  const tip = gw('rev-parse', 'HEAD');
  const commits = Number(gw('rev-list', '--count', `${main}..${tip}`));
  const changed = gw('status', '--porcelain', '--untracked-files=all') !== '';
  // As stored: the Git helper trims its output.
  const show: Show = (ref, path) => {
    try {
      return execFileSync('git', ['-C', dir, 'show', `${ref}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return undefined;
    }
  };
  let index = '';
  const originals = new Map<string, string>();
  if (changed) {
    try {
      index = gw('write-tree');
    } catch {
      return { action: 'stop', message: `${branch} has unresolved conflicts in ${dir}. Resolve them, then rerun.` };
    }
    const { source, log, board } = bookkeepingPaths(ctx);
    for (const path of [source, log?.path, log?.archivePath, board].filter((path): path is string => Boolean(path))) {
      if (existsSync(join(dir, path))) originals.set(path, readFileSync(join(dir, path), 'utf8'));
    }
  }
  const kept = setBookkeepingAside(ctx, dir, show, gw('merge-base', main, tip));
  if (changed) {
    gw('add', '-A');
    gw('-c', 'commit.gpgsign=false', 'commit', '--quiet', '--no-verify', '-m', WIP_SUBJECT);
  }

  /** Put the branch and the uncommitted work back as they were before the rebase. */
  const restore = () => {
    if (!changed) return;
    gw('reset', '--quiet', '--soft', tip);
    gw('read-tree', index);
    for (const [path, contents] of originals) writeFileSync(join(dir, path), contents);
  };

  const rebasing = () => existsSync(gitPath('rebase-merge')) || existsSync(gitPath('rebase-apply'));
  const unmerged = (): string[] => {
    try {
      return gw('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  const rebase = (...args: string[]) => gw('-c', 'core.hooksPath=/dev/null', '-c', 'core.editor=true', 'rebase', ...args);

  let failure: Error | undefined;
  try {
    rebase('--quiet', '--empty=keep', main);
  } catch (error) {
    failure = error as Error;
  }
  // The runner's own release edits clash with main's newer ones on every rebase. Where they are all
  // that a conflict holds, main's copy wins; they are redone on top below.
  while (failure && rebasing()) {
    const conflicts = unmerged();
    if (!conflicts.length || conflicts.some((path) => !kept.clean.has(path))) break;
    try {
      for (const path of conflicts) {
        gw('checkout', '--ours', '--', path);
        gw('add', '--', path);
      }
      rebase('--continue');
      failure = undefined;
    } catch (error) {
      failure = error as Error;
      // Settling the files left that commit empty: nothing of it remains to replay.
      if (!unmerged().length && rebasing()) {
        try {
          rebase('--skip');
          failure = undefined;
        } catch (skipped) {
          failure = skipped as Error;
        }
      }
    }
  }
  if (failure) {
    const conflicts = unmerged();
    if (rebasing()) {
      try {
        gw('rebase', '--abort');
      } catch {
        return { action: 'stop', message: `Rebasing ${branch} onto ${mainBranch} failed and could not be aborted. Check ${dir} (git status), then run git rebase --abort.` };
      }
    }
    const left = leaveConflicts && conflicts.some((path) => !kept.clean.has(path)) ? mergedTree(gw, main) : undefined;
    if (left) {
      // The whole of the branch as one uncommitted change on the new main, marked where the two disagree.
      const whole = gw('rev-parse', 'HEAD');
      gw('update-ref', `${beforeConflict(branch)}/${whole.slice(0, 12)}`, whole);
      gw('reset', '--quiet', '--hard', main);
      gw('read-tree', '-m', '-u', main, left);
      for (const path of kept.clean) if (show(main, path) !== undefined) gw('checkout', main, '--', path);
      gw('reset', '--quiet');
      const version = redoBookkeeping(ctx, dir, kept);
      return { action: 'rebased', worktree: dir, commits, keptChanges: true, conflicts: conflicts.filter((path) => !kept.clean.has(path)), ...(version && { version }) };
    }
    restore();
    const what = conflicts.length
      ? `conflicts with ${mainBranch} in:\n${conflicts.map((path) => `  ${path}`).join('\n')}`
      : `could not be rebased onto ${mainBranch} (${failure.message.split('\n')[0]}).`;
    return {
      action: 'stop',
      message: `${branch} ${what}\nThe branch and its uncommitted work were left as they were. Rebase it by hand (${changed ? `commit the work first, then ` : ''}${manual}, resolve, git rebase --continue) and rerun.`,
    };
  }

  if (changed && gw('show', '-s', '--format=%s', 'HEAD') === WIP_SUBJECT) gw('reset', '--quiet', 'HEAD~1');
  takeMainsBookkeeping(ctx, gw, dir, show, main, kept);
  const version = redoBookkeeping(ctx, dir, kept);
  return { action: 'rebased', worktree: dir, commits, keptChanges: changed, ...(version && { version }) };
}
