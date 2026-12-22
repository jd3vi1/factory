import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { today } from '../src/tickets/store.ts';
import { CLI } from './helpers/repo.ts';

it('factory --version works outside a project', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  expect(execFileSync(process.execPath, [CLI, '--version'], { cwd: tmpdir(), encoding: 'utf8' }).trim()).toBe(version);
});

it('dates are the local day, not the UTC one', () => {
  expect(today(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05');
  expect(today(new Date(2026, 11, 31, 23, 30))).toBe('2026-12-31');
});
