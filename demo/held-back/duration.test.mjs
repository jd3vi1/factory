/** Held back from the agent: run by demo/run.mjs on the finished branch. Checks only what the ticket says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDuration } from '../src/duration.js';

test('formatDuration', () => {
  assert.equal(formatDuration(59), '59s');
  assert.equal(formatDuration(60), '1m');
  assert.equal(formatDuration(3601), '1h 1s');
  assert.equal(formatDuration(90_000), '25h');
  assert.equal(formatDuration(0), '0s');
  for (const bad of [-5, 0.5, NaN]) assert.throws(() => formatDuration(bad), RangeError);
});
