/** Whether the project's files changed, the runner's own tickets and board aside. */
import { createHash } from 'node:crypto';
import type { Context } from '../context.ts';

export function treeFingerprint(ctx: Context): string | undefined {
  const { tickets, board } = ctx.config.paths;
  const files = ['.', ...[tickets, board].map((path) => `:(top,exclude,literal)${path}`)];
  try {
    const untracked = ctx.git('ls-files', '--others', '--exclude-standard', '--', ...files).split('\n').filter(Boolean);
    return createHash('sha256')
      .update(ctx.gitRaw('diff', 'HEAD', '--binary', '--no-ext-diff', '--', ...files))
      .update(untracked.length ? ctx.git('hash-object', '--', ...untracked) : '')
      .update(untracked.join('\n'))
      .digest('hex');
  } catch {
    // A diff too large to read, say: then nothing counts as unchanged.
    return undefined;
  }
}
