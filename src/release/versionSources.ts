/**
 * Where a project keeps its version. Writing changes only the version's own characters, so formatting,
 * comments and line endings stay as they were, and versions of dependencies are never touched.
 */
import { basename } from 'node:path';

export interface VersionSource {
  read(contents: string): string;
  write(contents: string, version: string): string;
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** `2.0.4` → `2.0.5`, `1.6.98-dev` → `1.6.99-dev`. */
export function nextPatch(version: string): string {
  const match = SEMVER.exec(version);
  if (!match) throw new Error(`Cannot bump version "${version}": it is not MAJOR.MINOR.PATCH (optionally with -suffix). Set the version to that form, then run again.`);
  const [, major, minor, patch, pre = '', build = ''] = match;
  return `${major}.${minor}.${BigInt(patch!) + 1n}${pre}${build}`;
}

/** Where a version's characters sit in the file (quotes excluded). */
type Span = { start: number; end: number };

/** A source built from a function that finds the version, the first span being the one that is read. */
function source(file: string, find: (contents: string) => Span[]): VersionSource {
  return {
    read(contents) {
      const { start, end } = find(contents)[0]!;
      return contents.slice(start, end);
    },
    write(contents, version) {
      if (!SEMVER.test(version)) throw new Error(`Cannot write "${version}" to ${file}: it is not a MAJOR.MINOR.PATCH version.`);
      const spans = find(contents);
      const current = contents.slice(spans[0]!.start, spans[0]!.end);
      // A second copy (project and tool.poetry) moves along only while it agrees with the first.
      const agreeing = spans.filter(({ start, end }) => contents.slice(start, end) === current).sort((a, b) => b.start - a.start);
      return agreeing.reduce((text, { start, end }) => text.slice(0, start) + version + text.slice(end), contents);
    },
  };
}

// --- package.json -----------------------------------------------------------

const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\]:]/g;

function jsonSpans(contents: string): Span[] {
  try {
    JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`package.json is not valid JSON (${(error as Error).message}). Fix it, then run again.`, { cause: error });
  }
  // Only the top object's own key: nested objects may have a "version" of their own.
  let depth = 0;
  let previous = '';
  let key = '';
  let found: Span | undefined;
  for (const match of contents.matchAll(JSON_TOKEN)) {
    const token = match[0];
    if (token === '{' || token === '[') depth++;
    else if (token === '}' || token === ']') depth--;
    else if (token === ':') key = previous;
    else if (depth === 1 && previous === ':' && key === '"version"') found = { start: match.index + 1, end: match.index + token.length - 1 };
    previous = token;
  }
  if (!found) throw new Error('package.json has no "version" string at its top level. Add one, such as "version": "0.1.0".');
  return [found];
}

// --- TOML -------------------------------------------------------------------

type TomlEntry = { path: string; value: string; span?: Span };

const KEY_PART = /[A-Za-z0-9_-]+|"(?:[^"\\]|\\.)*"|'[^']*'/g;
const STRING = /"""[\s\S]*?(?:"""(?!")|$)|'''[\s\S]*?(?:'''(?!')|$)|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/y;
const keyPath = (key: string) => (key.match(KEY_PART) ?? []).map((part) => part.replace(/^["']|["']$/g, '')).join('.');

/** Where the value starting at `from` ends: strings, arrays and inline tables may span lines. */
function valueEnd(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    const char = text[at]!;
    if (char === '"' || char === "'") {
      STRING.lastIndex = at;
      if (STRING.exec(text)) at = STRING.lastIndex - 1;
    } else if (char === '#') {
      if (!depth) return at;
      while (at + 1 < text.length && text[at + 1] !== '\n') at++;
    } else if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') depth--;
    else if (char === '\n' && !depth) return at;
  }
  return text.length;
}

/** Every `key = value` with its full dotted path. Enough TOML to find a version, not a validator. */
function tomlEntries(text: string): TomlEntry[] {
  const entries: TomlEntry[] = [];
  const statement = /[ \t\r\n\uFEFF]+|#[^\n]*|\[(\[?)([^\]\n]*)\]\]?[^\n]*|((?:[A-Za-z0-9_.\- \t]|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')+)=[ \t]*|[^\n]+/y;
  let table = '';
  let match: RegExpExecArray | null;
  while (statement.lastIndex < text.length && (match = statement.exec(text))) {
    const [, array, header, key] = match;
    if (header !== undefined) table = (array ? '[]' : '') + keyPath(header);
    else if (key !== undefined) {
      const from = statement.lastIndex;
      const end = valueEnd(text, from);
      const raw = text.slice(from, end).trimEnd();
      const quoted = /^(["'])(?!\1\1)[\s\S]*\1$/.test(raw);
      entries.push({
        path: [table, keyPath(key)].filter(Boolean).join('.'),
        value: raw,
        span: quoted ? { start: from + 1, end: from + raw.length - 1 } : undefined,
      });
      statement.lastIndex = end;
    }
  }
  return entries;
}

function tomlSpans(contents: string, paths: string[], missing: string): Span[] {
  const entries = tomlEntries(contents);
  const spans = paths.flatMap((path) => entries.find((entry) => entry.path === path && entry.span)?.span ?? []);
  if (!spans.length) throw new Error(missing);
  return spans;
}

const pyprojectSpans = (contents: string) => tomlSpans(contents, ['project.version', 'tool.poetry.version'],
  'pyproject.toml has no version string in [project] or [tool.poetry]. If the build backend derives it (dynamic = ["version"]), set version.source to "VERSION" or "none".');

function cargoSpans(contents: string): Span[] {
  // A package that inherits its version has no string of its own, so the workspace's is found.
  return tomlSpans(contents, ['package.version', 'workspace.package.version'],
    'Cargo.toml has no version string in [package] or [workspace.package]. If the package inherits it, point version.source at the workspace\'s Cargo.toml.');
}

// --- VERSION ----------------------------------------------------------------

function plainSpans(contents: string): Span[] {
  const value = contents.trim();
  if (!value || /\s/.test(value)) throw new Error('The VERSION file must hold one version, such as 0.1.0, and nothing else.');
  const start = contents.indexOf(value);
  return [{ start, end: start + value.length }];
}

const SOURCES: Record<string, (contents: string) => Span[]> = {
  'package.json': jsonSpans,
  'pyproject.toml': pyprojectSpans,
  'Cargo.toml': cargoSpans,
  VERSION: plainSpans,
};

/** The source for a path, chosen by its file name. `none` is handled by the caller. */
export function versionSourceFor(path: string): VersionSource {
  const name = basename(path);
  if (!Object.hasOwn(SOURCES, name)) throw new Error(`Cannot read a version from ${path}. Set version.source to a ${Object.keys(SOURCES).join(', ')} file, or "none".`);
  return source(path, SOURCES[name]!);
}
