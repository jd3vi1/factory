import { execFileSync } from 'node:child_process';

/** Run git and return its trimmed output; a failure throws. */
export type Git = (...args: string[]) => string;

/** What Git says when another process was at the same place at that moment. It had not begun, so the same command can be given again. */
const BUSY = /Unable to create '[^']*\.lock': File exists|could not lock config file|Invalid path '[^']*[/\\]worktrees[/\\]/;
const TRIES = 6;

/** Run something that calls Git; when another run was in the way for a moment, wait a little and run it again. */
export function patiently<T>(run: () => T): T {
  for (let tried = 1; ; tried++) {
    try {
      return run();
    } catch (error) {
      const said = `${(error as { stderr?: unknown }).stderr as string ?? ''}${(error as Error).message}`;
      if (tried >= TRIES || !BUSY.test(said)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * tried);
    }
  }
}

/** Output as stored: trimming would eat the status columns of `git status --porcelain`. */
export const gitRawIn = (dir: string): Git => (...args) =>
  patiently(() => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }));

export const gitIn = (dir: string): Git => {
  const raw = gitRawIn(dir);
  return (...args) => raw(...args).trim();
};
