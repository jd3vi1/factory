/** The version of a JSON manifest such as package.json. Other formats are not available yet. */
export const supportsSource = (source: string): boolean => source === 'none' || source.endsWith('.json');

export function readVersion(contents: string): string {
  const { version } = JSON.parse(contents) as { version?: unknown };
  if (typeof version !== 'string') throw new Error('The version file has no version field.');
  return version;
}

export function writeVersion(contents: string, version: string): string {
  const next = contents.replace(/^(\s*"version":\s*")[^"]+(")/m, `$1${version}$2`);
  if (next === contents) throw new Error('The version file has no version field to bump.');
  return next;
}

/** `2.0.4` → `2.0.5`, `1.6.98-dev` → `1.6.99-dev`. */
export function nextPatch(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)(-dev)?$/.exec(version);
  if (!match) throw new Error(`Cannot bump version ${version}.`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}${match[4] ?? ''}`;
}
