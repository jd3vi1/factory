/** The version of this program, as npm knows it. */
import { readFileSync } from 'node:fs';

let version: string | undefined;
/** Kept from the first call, so a long-running board says what it runs, not what was installed since. */
export const factoryVersion = (): string =>
  version ??= (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
