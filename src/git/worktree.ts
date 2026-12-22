/**
 * `factory run --worktree`: a batch of tickets runs in one git worktree, so the checkout you are in is never switched,
 * parked or rebased. These are the git pieces; `runner/batch.ts` drives them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gitIn, type Git } from './git.ts';
import { operationInProgress } from './rebase.ts';

export { gitIn } from './git.ts';

/** Where the batch worktree lives, beside the other Claude worktrees. */
export const worktreeDir = (root: string): string => join(root, '.claude', 'worktrees', 'tickets-batch');

export const worktreeDirty = (git: Git): boolean => Boolean(git('status', '--porcelain', '--untracked-files=all'));

/** Resume the next ticket where it stopped, or leave unrelated unfinished work in its own checkout. */
export function ensureBatchWorktree(git: Git, dir: string, base: string, ticketId: string, branches: string[]): { dir: string; reused: boolean } {
  const parent = dirname(dir);
  const folder = existsSync(parent) ? realpathSync(parent) : parent;
  const name = basename(dir);
  const registered = git('worktree', 'list', '--porcelain', '-z').split('\0\0').flatMap((block) => {
    const [head, ...fields] = block.split('\0');
    if (!head?.startsWith('worktree ')) return [];
    const path = head.slice(9);
    const leaf = basename(path);
    if (dirname(path) !== folder || (leaf !== name && !leaf.startsWith(`${name}-`))) return [];
    return [{
      path,
      branch: fields.find((field) => field.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length),
      locked: fields.some((field) => field === 'locked' || field.startsWith('locked ')),
    }];
  });
  const resumable = registered.filter(({ branch }) => branch && branches.includes(branch));
  if (resumable.length > 1) {
    throw new Error(`${ticketId} already has branches checked out in several batch worktrees: ${resumable.map(({ path }) => path).join(', ')}. Resolve which branch to resume, then rerun.`);
  }
  const [resume] = resumable;
  if (resume) {
    if (resume.locked) throw new Error(`${resume.path} is locked. Unlock it before resuming ${ticketId}.`);
    const busy = operationInProgress(gitIn(resume.path), resume.path);
    if (busy) throw new Error(busy);
    return { dir: resume.path, reused: true };
  }

  for (let slot = 0; ; slot += 1) {
    const leaf = slot === 0 ? name : slot === 1 ? `${name}-${ticketId}` : `${name}-${ticketId}-${slot}`;
    const path = join(folder, leaf);
    const existing = registered.find((worktree) => worktree.path === path);
    if (existing) {
      if (existing.locked || !existsSync(path)) continue;
      const inside = gitIn(path);
      if (worktreeDirty(inside) || operationInProgress(inside, path)) continue;
      return { dir: path, reused: true };
    }
    if (existsSync(path)) continue;
    git('worktree', 'add', '--detach', path, base);
    return { dir: path, reused: false };
  }
}

/** Resume local edits in place, and never carry them into a different ticket branch. */
export function enterBranch(git: Git, branch: string, base: string, resume: boolean): void {
  if (worktreeDirty(git)) {
    if (git('branch', '--show-current') === branch) return;
    throw new Error('The batch worktree has uncommitted changes for another branch. Its files were kept.');
  }
  if (resume) git('switch', branch);
  else git('switch', '-C', branch, base);
}

/**
 * Merge `branch` into `mainBranch` with a merge commit, wherever main lives. The branch must start from main's tip.
 * If a worktree has main checked out the merge happens there; otherwise the merge commit is made directly.
 */
export function mergeIntoMain(git: Git, mainBranch: string, branch: string, message: string): void {
  const block = git('worktree', 'list', '--porcelain').split(/\n\n+/).find((lines) => lines.split('\n').includes(`branch refs/heads/${mainBranch}`));
  const dir = block?.split('\n').find((line) => line.startsWith('worktree '))?.slice(9);
  if (dir) {
    execFileSync('git', ['merge', '--no-ff', '-m', message, branch], { cwd: dir, stdio: ['ignore', 'inherit', 'inherit'] });
    return;
  }
  const merge = git('commit-tree', `${branch}^{tree}`, '-p', `refs/heads/${mainBranch}`, '-p', `refs/heads/${branch}`, '-m', message);
  git('update-ref', `refs/heads/${mainBranch}`, merge);
}

/** Leave a merged ticket's branch (the worktree stays, detached) and delete it; `-D` because main need not be what HEAD sees as merged into. */
export function dropBranch(git: Git, branch: string): void {
  if (worktreeDirty(git)) throw new Error(`Kept ${branch} checked out because it has uncommitted changes.`);
  git('switch', '--detach');
  git('branch', '-D', branch);
}

/** Drop the batch worktree when every ticket in it is done. */
export function removeWorktree(git: Git, dir: string): void {
  const inside = gitIn(dir);
  const busy = operationInProgress(inside, dir);
  if (busy) throw new Error(busy);
  if (worktreeDirty(inside)) throw new Error(`Kept ${dir} because it has uncommitted changes.`);
  git('worktree', 'remove', '--force', dir);
}
