/** Held back from the agent: run by demo/run.mjs on the finished branch. Checks only what the ticket says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slugify } from '../src/slugify.js';

test('slugify', () => {
  assert.equal(slugify('Hello, World'), 'hello-world');
  assert.equal(slugify('Ünïcode Façade'), 'unicode-facade');
  assert.equal(slugify('__a__  b__'), 'a-b');
  assert.equal(slugify('v2.0 & later'), 'v2-0-later');
  assert.equal(slugify('!!!'), '');
  assert.equal(slugify(''), '');
});
