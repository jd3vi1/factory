/** Where a finished branch is reviewed. The address is known when the pull request is opened, so it is kept from then. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { hasRemote } from '../git/branches.ts';
import { compareUrl } from './modes.ts';

type Pulls = Record<string, string>;

/** In Git's own folder, which every worktree of the project shares and no commit picks up. */
const file = (ctx: Context) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), 'factory-pulls.json');

function load(ctx: Context): Pulls {
  try {
    return JSON.parse(readFileSync(file(ctx), 'utf8')) as Pulls;
  } catch {
    return {}; // None opened yet.
  }
}

/** Keep the pull request of `branch`, or forget an old one when none was opened this time. */
export function rememberPull(ctx: Context, branch: string, url: string | undefined): void {
  const pulls = load(ctx);
  if (pulls[branch] === url) return;
  if (url) pulls[branch] = url;
  else delete pulls[branch];
  writeFileSync(file(ctx), JSON.stringify(pulls));
}

/**
 * The pull request of `branch`; or, for one that was opened by hand or before addresses were kept, the Git host's
 * page that compares it with main, which leads to its pull request or offers to open one.
 */
export function pullLink(ctx: Context, branch: string): { url: string; label: string } | null {
  const kept = load(ctx)[branch];
  if (kept && /^https?:\/\//.test(kept)) return { url: kept, label: 'Open the pull request' };
  const { remote, main } = ctx.config.git;
  if (!hasRemote(ctx) || !ctx.git('for-each-ref', '--format=%(refname)', `refs/remotes/${remote}/${branch}`)) return null;
  const url = compareUrl(ctx.git('remote', 'get-url', remote), main, branch);
  return url ? { url, label: 'Find the pull request' } : null;
}
