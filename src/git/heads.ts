/** Which branches there are and which hold work, asked once for all tickets rather than once for each. */
import type { Context } from '../context.ts';
import { mainRef } from './branches.ts';
import { gitFedIn } from './git.ts';
import { keep, keptAnswer } from './remembering.ts';

export const TIPS = ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'];
export const unmergedArgs = (ctx: Context) => ['for-each-ref', '--format=%(refname)', `--no-merged=${mainRef(ctx)}`, 'refs/heads'];
/** The files a branch adds or changes. */
export const changedArgs = (base: string, tip: string) => ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=AM', `${base}...${tip}`, '--'];

/** A listing is read for every ticket: the same text is taken apart once. */
function once<T>(parse: (text: string) => T): (text: string) => T {
  let last: { text: string; value: T } | undefined;
  return (text) => {
    if (last?.text !== text) last = { text, value: parse(text) };
    return last.value;
  };
}
const parseTips = once((text) => new Map(text.split('\n').filter(Boolean).map((line) => line.slice('refs/heads/'.length).split(' ') as [string, string])));
const parseNames = once((text) => new Set(text.split('\n')));

/** Every branch and the commit it is at. */
export const tipsOf = (ctx: Pick<Context, 'git'>): Map<string, string> => parseTips(ctx.git(...TIPS));

export const mainTip = (ctx: Context) => tipsOf(ctx).get(ctx.config.git.main) ?? ctx.git('rev-parse', mainRef(ctx));

export type WorkBranch = { name: string; provider: string; tip: string };

/** The ticket's `<provider>/<id>` branches that hold commits main lacks. */
export function workBranches(ctx: Context, id: string): WorkBranch[] {
  const tips = tipsOf(ctx);
  const own = Object.keys(ctx.providers).flatMap((provider) => {
    const name = `${provider}/${id}`;
    const tip = tips.get(name);
    return tip ? [{ name, provider, tip }] : [];
  });
  // Main is only needed when there is a branch: without either, a new project has nothing to say.
  if (!own.length) return [];
  const unmerged = parseNames(ctx.git(...unmergedArgs(ctx)));
  return own.filter(({ name }) => unmerged.has(`refs/heads/${name}`));
}

export type Place = { branch: string; dir: string };

/** The worktree each ticket branch is checked out in. */
export function ticketWorktrees(ctx: Context): Map<string, Place> {
  const found = new Map<string, Place>();
  for (const block of ctx.git('worktree', 'list', '--porcelain').split(/\n\n+/)) {
    const lines = block.split('\n');
    const dir = lines.find((line) => line.startsWith('worktree '))?.slice(9);
    const branch = lines.find((line) => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length);
    const [provider, id, more] = branch?.split('/') ?? [];
    if (dir && branch && id && more === undefined && Object.hasOwn(ctx.providers, provider!)) found.set(id, { branch, dir });
  }
  return found;
}

export const BATCH = ['cat-file', '--batch'];
export const batchInput = (specs: readonly string[]) => specs.map((spec) => `${spec}\n`).join('');
/** The `<commit>:<path>` specs whose files are not kept yet. */
export const unread = (ctx: Context, specs: readonly string[]) => specs.filter((spec) => keptAnswer(ctx, ['show', spec]) === undefined);

/** Keep each file of a batch as `git show` would have answered. One that is missing is left to be asked for itself. */
export function keepBatch(ctx: Context, specs: readonly string[], output: Buffer): void {
  let at = 0;
  for (const spec of specs) {
    const end = output.indexOf('\n', at);
    const header = output.toString('utf8', at, end);
    at = end + 1;
    if (header.endsWith(' missing')) continue;
    const [, type, size] = header.split(' ');
    if (type === 'blob') keep(ctx, ['show', spec], output.toString('utf8', at, at + Number(size)));
    at += Number(size) + 1;
  }
}

/** Read many files at commits with one process. */
export function readAtOnce(ctx: Context, specs: readonly string[]): void {
  const todo = unread(ctx, specs);
  if (todo.length < 2) return;
  try {
    keepBatch(ctx, todo, gitFedIn(ctx.root)(BATCH, batchInput(todo)));
  } catch {
    // Each is then asked for by itself, which says what is wrong.
  }
}
