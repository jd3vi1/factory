import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

/** Delete a report left by an earlier run, make sure its folder exists, and return its full path. */
export function freshReport(path: string, root = process.cwd()): string {
  const full = resolve(root, path);
  rmSync(full, { force: true });
  mkdirSync(dirname(full), { recursive: true });
  return full;
}

/** The report's text, or undefined when the run wrote none. */
export function readReport(path: string | undefined, root: string): string | undefined {
  if (!path) return undefined;
  const full = resolve(root, path);
  try {
    return statSync(full).isFile() ? readFileSync(full, 'utf8') : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A path inside `root` as a relative one with forward slashes; anything else unchanged. */
export function fromRoot(path: string, root: string): string {
  if (!isAbsolute(path)) return path.replace(/^\.\//, '');
  const local = relative(root, path);
  return local && !local.startsWith('..') && !isAbsolute(local) ? local.split(sep).join('/') : path;
}

/** Drop terminal colours, including pytest's `#x1B[31m` spelling of the escape byte in XML. */
export const plainText = (text: string) => stripVTControlCharacters(text.replace(/#x1B/g, '\u001b')).replace(/\r\n?/g, '\n').trim();
