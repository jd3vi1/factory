/**
 * Lock files that repeat the project's own version. A release moves them along with the version file, so the
 * next install finds nothing to rewrite and leaves the checkout clean.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, posix } from 'node:path';
import { versionSourceFor } from './versionSources.ts';

type Update = (lock: string, version: string, source: string) => string;

/** The two places npm writes it: the top level and `packages[""]`. */
const npm: Update = (lock, version) => {
  let next = lock;
  try { next = versionSourceFor('package.json').write(lock, version); } catch { /* no version at the top */ }
  return next.replace(/("packages"\s*:\s*\{\s*""\s*:\s*\{[^{}]*?"version"\s*:\s*")[^"]*(")/, (_, before: string, after: string) => before + version + after);
};

/** Each `[[package]]` block, rewritten when it is the project itself. */
const packages = (lock: string, isOwn: (block: string) => boolean, version: string) =>
  lock.split(/^(?=\[\[package\]\])/m)
    .map((block) => (block.startsWith('[[package]]') && isOwn(block) ? block.replace(/^(version = ")[^"\n]*(")/m, (_, before: string, after: string) => before + version + after) : block))
    .join('');

const uv: Update = (lock, version) => packages(lock, (block) => /^source = \{ (?:editable|virtual) = "\." \}/m.test(block), version);

/** Cargo names no path, so it is the package of that name which comes from no registry. */
const cargo: Update = (lock, version, source) => {
  const name = /^\[package\][^[]*?^name\s*=\s*"([^"]+)"/m.exec(source)?.[1];
  return name ? packages(lock, (block) => block.includes(`\nname = "${name}"\n`) && !/^source = /m.test(block), version) : lock;
};

const LOCKS: Record<string, [file: string, update: Update][]> = {
  'package.json': [['package-lock.json', npm], ['npm-shrinkwrap.json', npm]],
  'pyproject.toml': [['uv.lock', uv]],
  'Cargo.toml': [['Cargo.lock', cargo]],
};

/** Paths of the lock files that may repeat the version in `source`. */
export function lockFilesFor(source: string): string[] {
  return (LOCKS[basename(source)] ?? []).map(([file]) => posix.join(dirname(source), file));
}

/** `lock` with the project's own version set to `version`; `contents` is the version file. */
export function lockWithVersion(path: string, lock: string, version: string, contents: string): string {
  const update = Object.values(LOCKS).flat().find(([file]) => file === basename(path))?.[1];
  return update ? update(lock, version, contents) : lock;
}

/** The files a bump to `version` changes, with their new contents: the version file, then its lock files. */
export function versionEdits(root: string, source: string, version: string): Map<string, string> {
  const contents = readFileSync(join(root, source), 'utf8');
  const edits = new Map([[source, versionSourceFor(source).write(contents, version)]]);
  for (const path of lockFilesFor(source)) {
    if (!existsSync(join(root, path))) continue;
    const lock = readFileSync(join(root, path), 'utf8');
    const next = lockWithVersion(path, lock, version, contents);
    if (next !== lock) edits.set(path, next);
  }
  return edits;
}

export function writeVersion(root: string, source: string, version: string): void {
  for (const [path, contents] of versionEdits(root, source, version)) writeFileSync(join(root, path), contents);
}
