import { execFileSync } from 'node:child_process';

/** Run git and return its trimmed output; a failure throws. */
export type Git = (...args: string[]) => string;

/** Output as stored: trimming would eat the status columns of `git status --porcelain`. */
export const gitRawIn = (dir: string): Git => (...args) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

export const gitIn = (dir: string): Git => {
  const raw = gitRawIn(dir);
  return (...args) => raw(...args).trim();
};
