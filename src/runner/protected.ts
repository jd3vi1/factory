/**
 * Paths a run may change but not release by itself: the runner's settings, CI, and the settings of tests,
 * linters and type checks. What counts is the net difference against main, renames and deletions included.
 * A `<glob>#<key-glob>` entry guards only those top-level keys of a JSON file, for files that mix such settings
 * with dependencies.
 * The globs and a ticket's `allows` are read from main, so an agent's own edits to them change nothing.
 */
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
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

/** A `protected` or `allows` entry: a whole file, or with `key` some of its top-level JSON keys. */
type Entry = { path: RegExp; key?: RegExp };

function parseEntry(entry: string): Entry {
  const at = entry.indexOf('#');
  return at < 0 ? { path: globToRegExp(entry) } : { path: globToRegExp(entry.slice(0, at)), key: globToRegExp(entry.slice(at + 1)) };
}

/** A JSON file's top-level keys; a missing file, or one that holds no object, has none. Undefined when it is not JSON. */
function topLevel(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return {};
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return undefined;
  }
}

/** The top-level keys that were added, removed or given another value; undefined when either side cannot be judged. */
function changedKeys(before: string | undefined, after: string | undefined): string[] | undefined {
  const a = topLevel(before);
  const b = topLevel(after);
  if (!a || !b) return undefined;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((key) => !Object.hasOwn(a, key) || !Object.hasOwn(b, key) || !isDeepStrictEqual(a[key], b[key]));
}

/** The file in the checkout, as Git would store it: a link is its target, not what it points to. */
function inCheckout(ctx: Context, path: string): string | undefined {
  const full = join(ctx.root, path);
  try {
    return lstatSync(full).isSymbolicLink() ? readlinkSync(full) : readFileSync(full, 'utf8');
  } catch {
    return undefined;
  }
}

/** What a branch is asked about to judge its paths: what it changed since it left `base`, and where it left. */
export const branchArgs = (base: string, head: string) => ({
  changed: ['diff', '--name-only', '--no-renames', '-z', `${base}...${head}`],
  left: ['merge-base', base, head],
});

/**
 * The protected paths that differ between `base` and `head` (a ref; the checkout, uncommitted and untracked
 * files included, when left out), less what the ticket allows. A guarded key is named as `path#key`.
 */
export function protectedHits(ctx: Context, { base, file, head }: { base: string; file: string; head?: string }): string[] {
  const guarded = protectedGlobs(ctx, base).map(parseEntry);
  if (!guarded.length) return [];
  const allowed = (mainTicket(ctx, base, file)?.allows ?? []).map(parseEntry);
  const changed = head
    ? lines(ctx.gitRaw(...branchArgs(base, head).changed))
    : [...lines(ctx.gitRaw('diff', '--name-only', '--no-renames', '-z', base)), ...lines(ctx.gitRaw('ls-files', '--others', '--exclude-standard', '-z'))];
  const log = logSettings(ctx.config);
  const own = new Set([log?.path, log?.archivePath]);
  const { source } = ctx.config.version;
  // Keys are compared with where the branch left main: what main changed since is not the run's doing.
  const from = head && changed.length ? ctx.git(...branchArgs(base, head).left) : base;
  const after = (path: string) => (head ? showAt(ctx, head, path) : inCheckout(ctx, path));
  return [...new Set(changed)].flatMap((path) => {
    if (own.has(path) || isTicketEdit(ctx, path)) return [];
    const guards = guarded.filter((entry) => entry.path.test(path));
    const allows = allowed.filter((entry) => entry.path.test(path));
    if (!guards.length || allows.some((entry) => !entry.key)) return [];
    const whole = guards.some((entry) => !entry.key);
    if (whole) {
      if (path === source && onlyVersion(ctx, path, base, after(path))) return [];
      if (!allows.length) return [path];
    }
    const keys = changedKeys(showAt(ctx, from, path), after(path));
    if (!keys) return [path];
    // The version in the version source is the runner's to bump.
    const judged = keys.filter((key) => !(path === source && key === 'version'));
    const refused = judged.filter((key) => (whole || guards.some((entry) => entry.key!.test(key))) && !allows.some((entry) => entry.key!.test(key)));
    if (!whole) return refused.map((key) => `${path}#${key}`);
    // A whole file changed in no key (layout only) is still changed.
    return refused.length || !judged.length ? [path] : [];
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
