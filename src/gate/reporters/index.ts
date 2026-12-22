import { junit } from './junit.ts';
import { plain } from './plain.ts';
import type { Reporter } from './types.ts';
import { vitestJson } from './vitest-json.ts';

export * from './describe.ts';
export * from './types.ts';
export { isPytest, junit, readJunitFailures } from './junit.ts';
export { plain } from './plain.ts';
export { readVitestFailures, vitestJson } from './vitest-json.ts';

const REPORTERS: Record<Reporter['id'], Reporter> = { 'vitest-json': vitestJson, junit, plain };

export function reporterFor(id: string): Reporter {
  if (!Object.hasOwn(REPORTERS, id)) throw new Error(`Unknown test reporter "${id}". Use one of: ${Object.keys(REPORTERS).join(', ')}.`);
  return REPORTERS[id as Reporter['id']];
}
