/** What the scripted agent writes for each ticket: working code, and one first attempt that is wrong. */
import { ticketFile, tickets } from './tickets.mjs';

const source = (lines) => `${lines.join('\n')}\n`;
const testFile = (module, name, checks) => source([
  "import assert from 'node:assert/strict';",
  "import { test } from 'node:test';",
  `import { ${name} } from '../src/${module}.js';`,
  '',
  `test('${module}', () => {`,
  ...checks.map((check) => `  ${check};`),
  '});',
]);

const csv = (quoted) => source([
  'export function parseCsvLine(line) {',
  "  const fields = [''];",
  '  let quoted = false;',
  '  for (let i = 0; i < line.length; i++) {',
  '    const char = line[i];',
  ...quoted,
  "    else if (char === ',' && !quoted) fields.push('');",
  '    else fields[fields.length - 1] += char;',
  '  }',
  "  if (quoted) throw new Error('Unclosed quote');",
  '  return fields;',
  '}',
]);

const SOLUTIONS = {
  slugify: {
    name: 'slugify',
    code: source([
      'export function slugify(text) {',
      "  return text.normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');",
      '}',
    ]),
    checks: ["assert.equal(slugify('Crème Brûlée, 2 ways!'), 'creme-brulee-2-ways')", "assert.equal(slugify('  --  '), '')"],
  },
  duration: {
    name: 'formatDuration',
    code: source([
      'export function formatDuration(seconds) {',
      "  if (!Number.isInteger(seconds) || seconds < 0) throw new RangeError('Expected a whole number of seconds, 0 or more');",
      "  const parts = [[Math.floor(seconds / 3600), 'h'], [Math.floor(seconds / 60) % 60, 'm'], [seconds % 60, 's']];",
      "  return parts.filter(([value]) => value).map(([value, unit]) => value + unit).join(' ') || '0s';",
      '}',
    ]),
    checks: ["assert.equal(formatDuration(3723), '1h 2m 3s')", "assert.equal(formatDuration(0), '0s')", 'assert.throws(() => formatDuration(-1), RangeError)'],
  },
  csv: {
    name: 'parseCsvLine',
    code: csv([
      "    if (quoted && char === '\"' && line[i + 1] === '\"') fields[fields.length - 1] += line[++i];",
      "    else if (char === '\"' && (quoted || !fields.at(-1))) quoted = !quoted;",
    ]),
    // The planted bug: a doubled quote is read as closing and reopening, so it vanishes.
    broken: csv(["    if (char === '\"') quoted = !quoted;"]),
    checks: ["assert.deepEqual(parseCsvLine('a,\"b,c\",d'), ['a', 'b,c', 'd'])", "assert.deepEqual(parseCsvLine('\"say \"\"hi\"\"\",x'), ['say \"hi\"', 'x'])", "assert.throws(() => parseCsvLine('\"open'))"],
  },
  lru: {
    name: 'LruCache',
    code: source([
      'export class LruCache {',
      '  #entries = new Map();',
      '  #capacity;',
      '  constructor(capacity) {',
      "    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError('Capacity must be a positive integer');",
      '    this.#capacity = capacity;',
      '  }',
      '  get size() { return this.#entries.size; }',
      '  get(key) {',
      '    if (!this.#entries.has(key)) return undefined;',
      '    const value = this.#entries.get(key);',
      '    this.set(key, value);',
      '    return value;',
      '  }',
      '  set(key, value) {',
      '    // A Map keeps insertion order, so the first key is the least recently used.',
      '    this.#entries.delete(key);',
      '    this.#entries.set(key, value);',
      '    if (this.#entries.size > this.#capacity) this.#entries.delete(this.#entries.keys().next().value);',
      '  }',
      '}',
    ]),
    checks: ["const cache = new LruCache(2)", "cache.set('a', 1)", "cache.set('b', 2)", "cache.get('a')", "cache.set('c', 3)", "assert.equal(cache.get('b'), undefined)", 'assert.equal(cache.size, 2)', 'assert.throws(() => new LruCache(0), RangeError)'],
  },
  semver: {
    name: 'compareVersions',
    code: source([
      "const ID = '(?:0|[1-9]\\\\d*|\\\\d*[A-Za-z-][0-9A-Za-z-]*)';",
      "const VERSION = new RegExp(`^(0|[1-9]\\\\d*)\\\\.(0|[1-9]\\\\d*)\\\\.(0|[1-9]\\\\d*)(?:-(${ID}(?:\\\\.${ID})*))?$`);",
      '',
      'function parse(text) {',
      '  const match = VERSION.exec(text);',
      '  if (!match) throw new TypeError(`Not a version: ${text}`);',
      "  return { core: match.slice(1, 4), pre: match[4]?.split('.') ?? [] };",
      '}',
      '',
      'function compare(a, b) {',
      '  const numeric = [a, b].map((part) => /^\\d+$/.test(part));',
      '  if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1;',
      '  if (numeric[0]) return Math.sign(Number(a) - Number(b));',
      '  return a < b ? -1 : a > b ? 1 : 0;',
      '}',
      '',
      'export function compareVersions(a, b) {',
      '  const [x, y] = [parse(a), parse(b)];',
      '  for (let i = 0; i < 3; i++) if (compare(x.core[i], y.core[i])) return compare(x.core[i], y.core[i]);',
      '  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);',
      '  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) if (compare(x.pre[i], y.pre[i])) return compare(x.pre[i], y.pre[i]);',
      '  return Math.sign(x.pre.length - y.pre.length);',
      '}',
    ]),
    checks: ["assert.equal(compareVersions('1.9.0', '1.10.0'), -1)", "assert.equal(compareVersions('1.0.0-alpha.2', '1.0.0-alpha.10'), -1)", "assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)", "assert.throws(() => compareVersions('1.0', '1.0.0'), TypeError)"],
  },
};

/** Invented token counts, so the cost column has something to add up. */
const usage = { input: 12_000, cachedInput: 4_000, output: 1_500 };

function steps(ticket) {
  const { module } = ticket;
  const { name, code, broken, checks } = SOLUTIONS[module];
  const step = (text) => ({
    write: { [`src/${module}.js`]: text, [`test/${module}.test.js`]: testFile(module, name, checks) },
    ticketFile: ticketFile(ticket), usage, sleep: 1000, handoff: `Scripted: wrote src/${module}.js and its test.`,
  });
  return broken ? [step(broken), step(code)] : [step(code)];
}

export const stubPlan = () => Object.fromEntries(tickets.map((ticket) => [ticket.id, steps(ticket)]));
