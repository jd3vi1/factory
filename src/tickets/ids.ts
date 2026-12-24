/** The highest ticket number in use anywhere in this repository, so two branches never take the same one. */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { vocabulary } from './schema.ts';

const FRESH_MS = 60_000, FETCH_MS = 10_000;
const looked = new Map<string, number>();

/** Fetch, so a number taken on another computer is not given again. Offline, what was fetched last has to do. */
export function seeRemoteTickets(ctx: Context): void {
  if (Date.now() - (looked.get(ctx.root) ?? 0) < FRESH_MS) return;
  looked.set(ctx.root, Date.now());
  try {
    ctx.git('remote', 'get-url', ctx.config.git.remote);
    execFileSync('git', ['-c', `remote.${ctx.config.git.remote}.followRemoteHEAD=never`, 'fetch', '--quiet', ctx.config.git.remote], { cwd: ctx.root, env: { ...ctx.env, GIT_TERMINAL_PROMPT: '0' }, stdio: 'ignore', timeout: FETCH_MS });
  } catch {
    // No remote, or no connection. A clash is settled once both tickets are on main (renumber.ts).
  }
}

export function highestTicketNumber(ctx: Context): number {
  const folder = ctx.config.paths.tickets;
  const { prefix } = vocabulary(ctx.config);
  const stem = new RegExp(`^${prefix}(\\d+)-.+\\.json$`);
  const names: string[] = [];
  const addFolder = (dir: string) => {
    if (existsSync(dir)) names.push(...readdirSync(dir));
  };
  const git = (...args: string[]) => {
    try {
      return ctx.git(...args).split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  addFolder(join(ctx.root, folder));
  // Every local and remote-tracking branch, then every worktree with its uncommitted files.
  for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes')) {
    names.push(...git('ls-tree', '--name-only', ref, '--', `${folder}/`).map((path) => path.slice(path.lastIndexOf('/') + 1)));
  }
  const below = git('rev-parse', '--show-prefix')[0] ?? '';
  for (const line of git('worktree', 'list', '--porcelain')) {
    if (line.startsWith('worktree ')) addFolder(join(line.slice(9), below, folder));
  }
  return names.reduce((highest, name) => Math.max(highest, Number(stem.exec(name)?.[1] ?? 0)), 0);
}
