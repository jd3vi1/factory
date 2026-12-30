/**
 * Git's answers, for as long as they hold. One look asks the same things again and again, so within it they are asked
 * once. Across looks only what is pinned to commit ids is kept, since that can never change: branches, worktrees,
 * ticket files, run status and settings are read anew every time.
 */
import type { Context } from '../context.ts';
import type { Git } from './git.ts';

const LIMIT = 32 * 1024 * 1024;
const LARGEST = 4 * 1024 * 1024;

const ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isId = (text: string) => ID.test(text);

/** Whether the answer to this command can never change. Anything not listed here is asked again. */
export function lasts([command, ...rest]: readonly string[]): boolean {
  if (command === 'merge-base') return rest.length === 2 && rest.every(isId);
  if (command === 'show') {
    const [spec = '', ...more] = rest;
    return !more.length && spec.includes(':') && isId(spec.slice(0, spec.indexOf(':')));
  }
  if (command === 'diff') {
    const paths = rest.indexOf('--');
    const before = paths < 0 ? rest : rest.slice(0, paths);
    const [range = '', ...more] = before.filter((one) => !one.startsWith('-'));
    const ends = range.split('...');
    return before.includes('--name-only') && !more.length && ends.length === 2 && ends.every(isId);
  }
  return false;
}

/** The answers that last, the least recently used first. */
const kept = new Map<string, { answer: string; bytes: number }>();
let size = 0;

const keyOf = (ctx: Pick<Context, 'root'>, args: readonly string[]) => [ctx.root, ...args].join('\0');

export function keptAnswer(ctx: Pick<Context, 'root'>, args: readonly string[]): string | undefined {
  const key = keyOf(ctx, args);
  const found = kept.get(key);
  if (!found) return undefined;
  kept.delete(key);
  kept.set(key, found);
  return found.answer;
}

/** Keep what Git answered, when that can never change and is not too large. A failure has no answer to keep. */
export function keep(ctx: Pick<Context, 'root'>, args: readonly string[], answer: string): void {
  if (!lasts(args)) return;
  const key = keyOf(ctx, args);
  const bytes = Buffer.byteLength(key) + Buffer.byteLength(answer);
  if (bytes > LARGEST) return;
  size += bytes - (kept.get(key)?.bytes ?? 0);
  kept.delete(key);
  kept.set(key, { answer, bytes });
  for (const [oldest, { bytes: freed }] of kept) {
    if (size <= LIMIT) break;
    kept.delete(oldest);
    size -= freed;
  }
}

const remembered = new WeakSet<Git>();

/**
 * A context for one look, which asks Git each thing once. Only for functions that just read: one that commits, moves a
 * branch or writes a record has to see what it changed. `listed` holds what was asked ahead, by the joined arguments.
 */
export function remembering(ctx: Context, listed = new Map<string, string>()): Context {
  if (remembered.has(ctx.git)) return ctx;
  const trimmed = new Map<string, string>();
  const gitRaw: Git = (...args) => {
    const key = args.join('\0');
    let answer = listed.get(key) ?? keptAnswer(ctx, args);
    if (answer === undefined) keep(ctx, args, answer = ctx.gitRaw(...args));
    listed.set(key, answer);
    return answer;
  };
  const git: Git = (...args) => {
    const key = args.join('\0');
    let answer = trimmed.get(key);
    if (answer === undefined) {
      const raw = listed.get(key) ?? (lasts(args) ? gitRaw(...args) : undefined);
      trimmed.set(key, answer = raw === undefined ? ctx.git(...args) : raw.trim());
    }
    return answer;
  };
  remembered.add(git);
  return { ...ctx, git, gitRaw };
}
