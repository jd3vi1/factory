/**
 * Paths a run may change but not release by itself: the runner's settings, CI, and the settings of tests,
 * linters and type checks. What counts is the net difference against main, renames and deletions included.
 * The globs and a ticket's `allows` are read from main, so an agent's own edits to them change nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { CONFIG_FILE } from '../config/defaults.ts';
import { parseConfig } from '../config/load.ts';
import { isTicketEdit, mainRef } from '../git/branches.ts';
import { logSettings } from '../release/log.ts';
import { versionSourceFor } from '../release/versionSources.ts';
import { parseTicket, updateTicket } from '../tickets/store.ts';
import type { Ticket } from '../tickets/schema.ts';

/** `**` crosses folders, `*` and `?` do not, `{a,b}` is either. A pattern with no slash matches at the top only. */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '{') { braces++; out += '(?:'; }
    else if (c === '}' && braces) { braces--; out += ')'; }
    else if (c === ',' && braces) out += '|';
    else out += c.replace(/[.+^$()|[\]\\{}]/, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** The file as it is at `ref`, or undefined when it is not there. */
export function showAt(ctx: Context, ref: string, path: string): string | undefined {
  try {
    return ctx.gitRaw('show', `${ref}:${path}`);
  } catch {
    return undefined;
  }
}

/** Main's `protected`, so a branch that edited its config cannot loosen it. */
export function protectedGlobs(ctx: Context, ref = mainRef(ctx)): string[] {
  const text = showAt(ctx, ref, CONFIG_FILE);
  if (text === undefined) return ctx.config.protected;
  try {
    return parseConfig(JSON.parse(text)).protected;
  } catch {
    return ctx.config.protected;
  }
}

/** The ticket as main has it; undefined when main has none. */
export function mainTicket(ctx: Context, ref: string, file: string): Ticket | undefined {
  const text = showAt(ctx, ref, `${ctx.config.paths.tickets}/${file}`);
  if (text === undefined) return undefined;
  try {
    return parseTicket(ctx, file, text);
  } catch {
    return undefined;
  }
}

/** A version file whose only change is its version is the runner's own edit. */
export function onlyVersion(ctx: Context, path: string, base: string, after: string | undefined): boolean {
  const before = showAt(ctx, base, path);
  if (before === undefined || after === undefined) return false;
  const source = versionSourceFor(path);
  try {
    return source.write(before, source.read(after)).trim() === after.trim();
  } catch {
    return false;
  }
}

const lines = (text: string) => text.split('\0').filter(Boolean);

/**
 * The protected paths that differ between `base` and `head` (a ref; the checkout, uncommitted and untracked
 * files included, when left out), less what the ticket allows.
 */
export function protectedHits(ctx: Context, { base, file, head }: { base: string; file: string; head?: string }): string[] {
  const globs = protectedGlobs(ctx, base).map(globToRegExp);
  if (!globs.length) return [];
  const allowed = (mainTicket(ctx, base, file)?.allows ?? []).map(globToRegExp);
  const changed = head
    ? lines(ctx.gitRaw('diff', '--name-only', '--no-renames', '-z', `${base}...${head}`))
    : [...lines(ctx.gitRaw('diff', '--name-only', '--no-renames', '-z', base)), ...lines(ctx.gitRaw('ls-files', '--others', '--exclude-standard', '-z'))];
  const log = logSettings(ctx.config);
  const own = new Set([log?.path, log?.archivePath]);
  const { source } = ctx.config.version;
  return [...new Set(changed)].filter((path) => {
    if (own.has(path) || isTicketEdit(ctx, path) || !globs.some((glob) => glob.test(path)) || allowed.some((glob) => glob.test(path))) return false;
    if (path !== source) return true;
    const after = head ? showAt(ctx, head, path) : existsSync(join(ctx.root, path)) ? readFileSync(join(ctx.root, path), 'utf8') : undefined;
    return !onlyVersion(ctx, path, base, after);
  }).sort();
}

/** `allows` is a person's to write, on main. Put main's value back on any ticket file the run changed. */
export function restoreAllows(ctx: Context, base: string): void {
  const { tickets } = ctx.config.paths;
  const changed = [
    ...lines(ctx.gitRaw('diff', '--name-only', '--no-renames', '-z', base, '--', tickets)),
    ...lines(ctx.gitRaw('ls-files', '--others', '--exclude-standard', '-z', '--', tickets)),
  ];
  for (const path of changed) {
    const file = path.slice(tickets.length + 1);
    if (!path.endsWith('.json') || !existsSync(join(ctx.root, path))) continue;
    let current: Ticket;
    try {
      current = parseTicket(ctx, file, readFileSync(join(ctx.root, path), 'utf8'));
    } catch {
      continue;
    }
    const allows = mainTicket(ctx, base, file)?.allows;
    if (JSON.stringify(current.allows) !== JSON.stringify(allows)) updateTicket(ctx, file, () => ({ allows }));
  }
}

export const protectedNote = (paths: string[]) => `Protected paths changed, so this is not released by itself: ${paths.join(', ')}.`;
