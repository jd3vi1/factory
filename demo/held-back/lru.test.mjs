/** Held back from the agent: run by demo/run.mjs on the finished branch. Checks only what the ticket says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LruCache } from '../src/lru.js';

test('LruCache', () => {
  const cache = new LruCache(2);
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('a', 10);
  assert.equal(cache.size, 2);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 10);
  cache.set('d', 4);
  assert.equal(cache.get('c'), undefined);
  assert.equal(cache.get('a'), 10);
  assert.equal(cache.get('d'), 4);
  assert.equal(cache.get('missing'), undefined);
  for (const bad of [0, -1, 1.5]) assert.throws(() => new LruCache(bad), RangeError);
});
