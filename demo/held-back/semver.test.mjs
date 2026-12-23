/** Held back from the agent: run by demo/run.mjs on the finished branch. Checks only what the ticket says. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions } from '../src/semver.js';

test('compareVersions', () => {
  const ordered = ['0.9.9', '1.0.0-1', '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.2.0', '1.10.0', '10.0.0'];
  ordered.forEach((a, i) => ordered.forEach((b, j) => assert.equal(compareVersions(a, b), Math.sign(i - j), `${a} against ${b}`)));
  for (const bad of ['1.0', 'v1.0.0', '1.0.0.0', 'one', '']) assert.throws(() => compareVersions(bad, '1.0.0'), TypeError);
});
