/** The five invented tickets. Each has its own module and test file, so no two can conflict. */

/** `what` states every behaviour the held-back tests check: they must not ask for anything unsaid. */
const TICKETS = [
  {
    id: 'T-001', module: 'slugify', title: 'Turn a title into a URL slug',
    what: 'Add src/slugify.js exporting `slugify(text)`. Lowercase the text, drop accents (Unicode NFKD, then remove combining marks, so "é" becomes "e"), replace every run of characters other than a-z and 0-9 with a single "-", and trim "-" from both ends. Text with nothing left gives "". Add test/slugify.test.js with node:test.',
    criteria: ['slugify("Crème Brûlée, 2 ways!") returns "creme-brulee-2-ways"', 'slugify("  --  ") returns ""'],
  },
  {
    id: 'T-002', module: 'duration', title: 'Format a number of seconds as a duration',
    what: 'Add src/duration.js exporting `formatDuration(seconds)` for a whole number of seconds, 0 or more. Return the non-zero parts of hours, minutes and seconds as "1h 2m 3s", in that order and separated by one space. Hours are not turned into days. 0 gives "0s". A negative or non-integer input throws a RangeError. Add test/duration.test.js with node:test.',
    criteria: ['formatDuration(3723) returns "1h 2m 3s" and formatDuration(3600) returns "1h"', 'formatDuration(0) returns "0s"', 'formatDuration(-1) and formatDuration(1.5) throw a RangeError'],
  },
  {
    id: 'T-003', module: 'csv', title: 'Parse one line of CSV with quoted fields',
    what: 'Add src/csv.js exporting `parseCsvLine(line)`, which returns an array of strings. Fields are separated by commas and are not trimmed. A field may be wrapped in double quotes; inside them a comma is literal and "" means one double quote. Empty fields are kept, and an empty line gives [""]. A quoted field that is never closed throws an Error. Add test/csv.test.js with node:test.',
    criteria: ['parseCsvLine(\'a,"b,c",d\') returns ["a", "b,c", "d"]', 'Doubled quotes inside a quoted field become one quote', 'An unclosed quoted field throws an Error'],
  },
  {
    id: 'T-004', module: 'lru', title: 'A least-recently-used cache',
    what: 'Add src/lru.js exporting `class LruCache` with `constructor(capacity)`, `get(key)`, `set(key, value)` and a `size` getter. `get` returns the value, or undefined when the key is absent. Both `get` of a present key and `set` make that key the most recently used. When `set` takes the cache over capacity, evict the least recently used key. A capacity that is not a positive integer throws a RangeError. Add test/lru.test.js with node:test.',
    criteria: ['Adding past capacity evicts the least recently used key, counting reads as use', 'Setting a present key replaces its value without evicting another', 'new LruCache(0) throws a RangeError'],
  },
  {
    id: 'T-005', module: 'semver', title: 'Compare two semantic versions',
    what: 'Add src/semver.js exporting `compareVersions(a, b)`, which returns -1, 0 or 1. Versions are MAJOR.MINOR.PATCH with an optional "-prerelease" (no build metadata). Compare the three numbers as numbers. Order prereleases as Semantic Versioning 2.0.0 does: a prerelease comes before its release; its dot-separated identifiers are compared one by one, numeric ones as numbers and before non-numeric ones, others in ASCII order; a shorter list comes first when all before it are equal. Anything that is not such a version throws a TypeError. Add test/semver.test.js with node:test.',
    criteria: ['compareVersions("1.9.0", "1.10.0") returns -1', 'compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10") returns -1 and "1.0.0-rc.1" comes before "1.0.0"', 'compareVersions("1.0", "1.0.0") throws a TypeError'],
  },
];

export const tickets = TICKETS;
export const ticketFile = ({ id, module }) => `docs/tickets/${id}-${module}.json`;

export function ticketJson(ticket) {
  const { id, module, title, what, criteria } = ticket;
  return JSON.stringify({
    id, title, type: 'feature', status: 'ready', priority: 'P2', epic: 'Demo', created: '2026-01-01', what,
    criteria: [...criteria, `test/${module}.test.js covers these and passes`].map((text) => ({ checked: false, text })),
    verify: [`node --test test/${module}.test.js`],
  }, null, 2) + '\n';
}
