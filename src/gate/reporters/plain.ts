import type { Reporter } from './types.ts';

/** Exit code only: no report, no failures, no rerun. The log tail is what the next attempt sees. */
export const plain: Reporter = {
  id: 'plain',
  prepare: () => ({ args: [] }),
  read: () => [],
  isTimeout: () => false,
};
