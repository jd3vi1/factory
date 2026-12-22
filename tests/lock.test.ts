/** Lock files, and two real runner processes that want the same thing. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { adoptLock, lockHolder, tryLock } from '../src/lock/lock.ts';
import { locksDir } from '../src/lock/runner.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const dir = mkdtempSync(join(tmpdir(), 'factory-locks-'));
const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const repo of repos.splice(0)) repo.done();
});

const owner = (name: string, fields: Record<string, unknown>) => writeFileSync(join(dir, `${name}.lock`), JSON.stringify({ pid: process.pid, host: hostname(), startedAt: '2026-01-01T00:00:00.000Z', token: 'other', ...fields }));

describe('lock files', () => {
  it('gives a lock to one holder until it is released', () => {
    const first = tryLock(dir, 'a');
    expect(first).toHaveProperty('token');
    expect(tryLock(dir, 'a')).toMatchObject({ holder: { pid: process.pid } });
    (first as { release: () => void }).release();
    expect(lockHolder(dir, 'a')).toBeUndefined();
    expect(tryLock(dir, 'a')).toHaveProperty('token');
  });

  it('takes over from a process that is gone, or whose pid was reused', () => {
    owner('gone', { pid: spawnSync(process.execPath, ['-e', '']).pid });
    expect(tryLock(dir, 'gone')).toHaveProperty('token');
    owner('reused', { processStart: 'Mon Jan  1 00:00:00 2001' });
    expect(tryLock(dir, 'reused')).toHaveProperty('token');
    owner('elsewhere', { pid: 1, host: 'another-computer' });
    expect(tryLock(dir, 'elsewhere')).toHaveProperty('holder');
  });

  it('lets a child adopt its parent\'s lock and hand it back', () => {
    const parent = tryLock(dir, 'child') as { token: string; release: () => void };
    expect(adoptLock(dir, 'child', 'wrong')).toBeUndefined();
    const child = adoptLock(dir, 'child', parent.token)!;
    child.release();
    expect(lockHolder(dir, 'child')?.token).toBe(parent.token);
    parent.release();
    expect(lockHolder(dir, 'child')).toBeUndefined();
  });
});

const until = async (check: () => boolean) => {
  for (let i = 0; i < 400 && !check(); i++) await sleep(50);
  expect(check()).toBe(true);
};

describe.concurrent('two runners', () => {
  it('never run one ticket at once, in one checkout or from two worktrees', { timeout: 90_000 }, async () => {
    const r = make();
    const id = r.ticket(1);
    r.ticket(2);
    r.plan({ [id]: [{ write: { 'started.txt': '1' }, sleep: 6000 }] });
    const other = join(r.root, 'other');
    r.git('worktree', 'add', '--quiet', '-b', 'stub/T-002', other);
    const first = r.cli(['run', id]);
    await until(() => r.exists('started.txt'));
    const [same, elsewhere] = await Promise.all([r.cli(['run', id]), r.cli(['run', id], {}, other)]);
    expect(same.status, same.out).toBe(3);
    expect(same.out).toContain('Another run is working in this checkout');
    expect(elsewhere.status, elsewhere.out).toBe(3);
    expect(elsewhere.out).toContain(`${id} is being run by another process`);
    const done = await first;
    expect(done.status, done.out).toBe(0);
    expect(r.readTicket(id).agentUsage).toHaveLength(1);
  });

  it('release one after the other, each ticket once', { timeout: 90_000 }, async () => {
    const r = make({ config: { release: { when: 'after-merge' } } });
    const ids = [r.ticket(1), r.ticket(2)];
    r.plan(Object.fromEntries(ids.map((id) => [id, [{ write: { [`${id}.txt`]: id } }]])));
    expect((await r.cli(['run', '1,2'])).status).toBe(0);
    const held = tryLock(locksDir(r.context()), 'release') as { release: () => void };
    const gaveUp = await r.cli(['release'], { FACTORY_LOCK_WAIT_MS: '300' });
    expect(gaveUp.status).toBe(1);
    expect(gaveUp.out).toContain('Gave up waiting for the release lock');
    expect(r.git('tag', '--list')).toBe('');
    const both = [r.cli(['release']), r.cli(['release'])];
    await sleep(3000);
    held.release();
    const runs = await Promise.all(both);
    expect(runs.map((run) => run.status), runs.map((run) => run.out).join()).toEqual([0, 0]);
    expect(runs.filter((run) => run.out.includes('Waiting for the release lock')).length).toBeGreaterThan(0);
    expect(runs.filter((run) => run.out.includes('Nothing to release'))).toHaveLength(1);
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2');
    expect((JSON.parse(readFileSync(join(r.dir, 'package.json'), 'utf8')) as { version: string }).version).toBe('1.0.2');
  });
});
