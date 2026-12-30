import { execFile, execFileSync } from 'node:child_process';

/** Run git and return its trimmed output; a failure throws. */
export type Git = (...args: string[]) => string;

/** What Git says when another process was at the same place at that moment. It had not begun, so the same command can be given again. */
const BUSY = /Unable to create '[^']*\.lock': File exists|could not lock config file|Invalid path '[^']*[/\\]worktrees[/\\]/;
const TRIES = 6;
const MOST = 256 * 1024 * 1024;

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
  patiently(() => execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: MOST, stdio: ['ignore', 'pipe', 'pipe'] }));

/** The same Git with input on its standard input, and its output as bytes. */
export const gitFedIn = (dir: string) => (args: readonly string[], input: string): Buffer =>
  patiently(() => execFileSync('git', args, { cwd: dir, input, maxBuffer: MOST, stdio: ['pipe', 'pipe', 'pipe'] }));

/** The same without holding up the process, for reading ahead. No second try: whoever needs the answer asks as above. */
export const gitAheadIn = (dir: string) => (args: readonly string[], input?: string): Promise<Buffer> => new Promise((resolve, reject) => {
  const child = execFile('git', args, { cwd: dir, encoding: 'buffer', maxBuffer: MOST }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  // Git may end before it has read everything; its exit says what happened.
  child.stdin?.on('error', () => {});
  child.stdin?.end(input);
});

export const gitIn = (dir: string): Git => {
  const raw = gitRawIn(dir);
  return (...args) => raw(...args).trim();
};
