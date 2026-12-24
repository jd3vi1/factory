/** The version of this program, as npm knows it. */
import { readFileSync } from 'node:fs';

const about = () => JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
const read = () => about().version;

/** What npm calls it. */
export const factoryPackage = () => about().name;

let version: string | undefined;
/** Kept from the first call, so a long-running board says what it runs, not what was installed since. */
export const factoryVersion = (): string => version ??= read();

/** The version that has taken this one's place on disk since it started, or null. */
export function newerOnDisk(readVersion = read): string | null {
  try {
    const now = readVersion();
    return now === factoryVersion() ? null : now;
  } catch {
    return null; // Being installed right now.
  }
}
