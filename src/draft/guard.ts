/**
 * The drafting agent may only read. Git can say exactly what changed, so take the working tree before it runs
 * and, after, put back only what it changed. What it wrote is kept aside first: nothing is lost.
 * Files Git ignores are not watched.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Context } from '../context.ts';

export type Snapshot = { head: string; branch: string; tree: string; staged: string; index: Buffer | undefined };

export type Undone = {
  /** Files put back as they were. */
  restored: string[];
  /** Where the agent's versions of them are kept. */
  keptIn?: string;
  /** HEAD or the branch moved, so nothing was touched. */
  moved?: string;
};

function gitWith(root: string, index: string | undefined, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
    env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
  });
}

const indexPath = (root: string) => resolve(root, gitWith(root, undefined, 'rev-parse', '--git-path', 'index').trim());

/** A throwaway index, so the real one is never touched. */
function withScratchIndex<T>(root: string, use: (index: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'factory-index-'));
  try {
    const index = join(dir, 'index');
    if (existsSync(indexPath(root))) copyFileSync(indexPath(root), index);
    return use(index);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const workingTree = (root: string) => withScratchIndex(root, (index) => {
  gitWith(root, index, 'add', '-A');
  return gitWith(root, index, 'write-tree').trim();
});

function read(ctx: Context): Snapshot {
  const { root } = ctx;
  const path = indexPath(root);
  let head = '';
  try {
    head = gitWith(root, undefined, 'rev-parse', '--verify', '--quiet', 'HEAD').trim();
  } catch {
    // No commit yet.
  }
  return {
    head,
    branch: gitWith(root, undefined, 'branch', '--show-current').trim(),
    index: existsSync(path) ? readFileSync(path) : undefined,
    staged: gitWith(root, undefined, 'ls-files', '--stage', '-z'),
    tree: workingTree(root),
  };
}

export const snapshot = read;

export function undoChanges(ctx: Context, before: Snapshot, keepIn: string): Undone {
  const { root } = ctx;
  const now = read(ctx);
  if (now.head !== before.head || now.branch !== before.branch) {
    return { restored: [], moved: `HEAD was ${before.branch || 'detached'} at ${before.head.slice(0, 7)} and is now ${now.branch || 'detached'} at ${now.head.slice(0, 7)}` };
  }
  // NUL-separated `status path` pairs, without rename detection.
  const fields = gitWith(root, undefined, 'diff-tree', '-r', '-z', '--no-renames', '--name-status', before.tree, now.tree).split('\0');
  const added: string[] = [];
  const changed: string[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) (fields[at] === 'A' ? added : changed).push(fields[at + 1]!);
  for (const path of [...added, ...changed]) {
    const file = join(root, path);
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    mkdirSync(dirname(join(keepIn, path)), { recursive: true });
    copyFileSync(file, join(keepIn, path));
  }
  for (const path of added) rmSync(join(root, path), { force: true, recursive: true });
  if (changed.length) {
    withScratchIndex(root, (index) => {
      gitWith(root, index, 'read-tree', before.tree);
      gitWith(root, index, 'checkout-index', '--force', '--', ...changed);
    });
  }
  if (before.index && now.staged !== before.staged) writeFileSync(indexPath(root), before.index);
  const restored = [...added, ...changed].sort();
  return { restored, ...restored.length ? { keptIn: keepIn } : {} };
}
