/**
 * A throwaway copy of the checkout, for an agent that may only read. It runs in a detached worktree made from
 * a commit of the working tree as it is now, uncommitted work included, so whatever it writes is thrown away
 * with the worktree. Nothing in the real checkout is rewritten: not its files, its index or any ref.
 * Files Git ignores are not copied, and nothing is installed.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { patiently } from './git.ts';

/** The commit is never published or referred to, so it needs no one's identity. */
const AUTHOR = { GIT_AUTHOR_NAME: 'factory', GIT_AUTHOR_EMAIL: 'factory@localhost', GIT_COMMITTER_NAME: 'factory', GIT_COMMITTER_EMAIL: 'factory@localhost' };
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

function git(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string {
  return patiently(() => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...env },
  }));
}

/** The tree of everything in `dir` that Git does not ignore, built in a scratch index. */
function workingTree(dir: string): string {
  const scratch = mkdtempSync(join(tmpdir(), 'factory-index-'));
  try {
    const index = join(scratch, 'index');
    const real = resolve(dir, git(dir, {}, 'rev-parse', '--git-path', 'index').trim());
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Git trusts a file's recorded state only when the index is newer than it: the copy must not look newer.
      const { atimeMs, mtimeMs } = statSync(real);
      utimesSync(index, atimeMs / 1000, mtimeMs / 1000 - 1);
    }
    const env = { GIT_INDEX_FILE: index };
    git(dir, env, 'add', '-A');
    return git(dir, env, 'write-tree').trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A commit of the working tree on top of HEAD, or with no parent before the first commit. No ref moves. */
function commitWorkingTree(root: string, tree: string): string {
  let head: string | undefined;
  try {
    head = git(root, {}, 'rev-parse', '--verify', '--quiet', 'HEAD').trim();
  } catch {
    // No commit yet.
  }
  return git(root, AUTHOR, '-c', 'commit.gpgsign=false', 'commit-tree', tree, ...head ? ['-p', head] : [], '-m', 'factory: snapshot of the working tree').trim();
}

/**
 * Call `use` with the folder in the copy that matches `ctx.root`. The copy is removed afterwards, also when
 * `use` throws or the process is interrupted, and one line names the files it wrote.
 */
export async function withSnapshotWorktree<T>(ctx: Context, use: (cwd: string) => T | Promise<T>): Promise<T> {
  const runs = join(ctx.root, ctx.config.paths.runs);
  ensureIgnored(ctx, runs);
  const dir = join(runs, 'snapshots', `${process.pid}-${randomUUID().slice(0, 8)}`);
  const tree = workingTree(ctx.root);
  const commit = commitWorkingTree(ctx.root, tree);
  const below = git(ctx.root, {}, 'rev-parse', '--show-prefix').trim();

  const remove = () => {
    const unregister = () => {
      try {
        git(ctx.root, {}, 'worktree', 'remove', '--force', dir);
      } catch {
        // Not registered, or its folder is half gone.
      }
    };
    unregister();
    if (!existsSync(dir)) return;
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    unregister();
  };
  const unhook = () => {
    for (const signal of SIGNALS) process.off(signal, interrupted);
    process.off('exit', remove);
  };
  const interrupted = (signal: NodeJS.Signals) => {
    remove();
    unhook();
    // With no other handler left to see to it, the signal still has to end this process.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const signal of SIGNALS) process.prependListener(signal, interrupted);
  process.on('exit', remove);

  try {
    mkdirSync(join(runs, 'snapshots'), { recursive: true });
    git(ctx.root, {}, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', dir, commit);
    const cwd = join(dir, below);
    mkdirSync(cwd, { recursive: true });
    try {
      return await use(cwd);
    } finally {
      const written = git(ctx.root, {}, 'diff-tree', '-r', '--no-renames', '--name-only', tree, workingTree(dir)).split('\n').filter(Boolean);
      if (written.length) ctx.log(`Note: the agent wrote files, which it must not do; they were thrown away with its copy: ${written.join(', ')}.`);
    }
  } finally {
    unhook();
    remove();
  }
}
