/** Held back from the agent: run by demo/run.mjs on the finished branch. Checks only what the ticket says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsvLine } from '../src/csv.js';

test('parseCsvLine', () => {
  assert.deepEqual(parseCsvLine('a, b ,c'), ['a', ' b ', 'c']);
  assert.deepEqual(parseCsvLine(',,'), ['', '', '']);
  assert.deepEqual(parseCsvLine(''), ['']);
  assert.deepEqual(parseCsvLine('"",x'), ['', 'x']);
  assert.deepEqual(parseCsvLine('1,"two, ""2""",3'), ['1', 'two, "2"', '3']);
  assert.deepEqual(parseCsvLine('""""'), ['"']);
  assert.throws(() => parseCsvLine('a,"b'), Error);
});
