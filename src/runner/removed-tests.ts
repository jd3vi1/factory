/**
 * Test files a run removed. Named for whoever reads the ticket or the pull request, never held back for it:
 * deleting a test is often right, but should not go unseen.
 */
import type { Context } from '../context.ts';

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__)\/|(?:^|\/)(?:[^/]*\.(?:test|spec)\.[^/]*|test_[^/]*\.py|[^/]*_test\.(?:py|go))$/;

/** Deleted, or renamed to something that is not a test, between `base` and `head` (the index when left out). */
export function removedTests(ctx: Context, { base, head }: { base: string; head?: string }): string[] {
  const range = head ? [`${base}...${head}`] : ['--cached', base];
  const fields = ctx.gitRaw('diff', '--name-status', '--find-renames', '-z', ...range).split('\0');
  const gone: string[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++]!;
    const path = fields[i++]!;
    // A rename or copy is followed by where it went.
    const to = /^[RC]/.test(status) ? fields[i++] : undefined;
    const removed = status === 'D' || (status.startsWith('R') && !TEST_PATH.test(to!));
    if (removed && TEST_PATH.test(path)) gone.push(path);
  }
  return gone.sort();
}

export const removedTestsNote = (paths: string[]) => `Test files were removed: ${paths.join(', ')}.`;
