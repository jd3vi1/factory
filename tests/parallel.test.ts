/** `factory run --parallel`: a worktree and a runner process per ticket, releasing one at a time. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { CLI, tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const worktrees = (r: Repo) => r.git('worktree', 'list').split('\n').length;
const onMain = (r: Repo, id: string) => JSON.parse(r.git('show', `main:docs/tickets/${id}-sample.json`)) as { status: string; version?: string };
const tree = (r: Repo, id: string) => join(r.dir, '.claude', 'worktrees', `ticket-${id}`);
const until = async (check: () => boolean) => {
  for (let i = 0; i < 600 && !check(); i++) await sleep(50);
  expect(check()).toBe(true);
};

describe.concurrent('factory run --parallel', () => {
  it('runs tickets that start from the same file one after the other, and takes ids apart by spaces', async () => {
    const r = make();
    r.write('src/shared.ts', 'one\n');
    r.write('GUIDE.md', 'Read me.\n');
    r.git('add', '-A');
    r.git('commit', '-qm', 'Shared file');
    r.git('push', '-q', 'origin', 'main');
    const ids = [r.ticket(1, { startHere: ['GUIDE.md', 'src/shared.ts (the list)'] }), r.ticket(2, { startHere: ['`src/shared.ts`'] }), r.ticket(3, { startHere: ['GUIDE.md'] })];
    r.plan({
      [ids[0]!]: [{ write: { 'src/shared.ts': 'two\n' }, sleep: 500 }],
      [ids[1]!]: [{ write: { 'src/shared.ts': 'three\n' } }],
      [ids[2]!]: [{ write: { 'other.txt': 'other' } }],
    });
    const run = await r.cli(['run', ...ids, '--parallel', '3']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('T-002 waits for T-001: both start from src/shared.ts.');
    expect(run.out).not.toContain('T-003 waits');
    expect(r.git('show', 'main:src/shared.ts')).toBe('three');
  });

  it('releases tickets that edit different files, in turn and with consecutive versions', { timeout: 120_000 }, async () => {
    const r = make({
      config: {
        install: ['node', '-e', "require('node:fs').appendFileSync('../installs.txt', 'x')"],
        ports: { reserved: [41005], probe: { web: 3000 }, perRun: { base: 41000, size: 10 } },
      },
    });
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3, { dependsOn: ['T-001'] })];
    r.plan(Object.fromEntries(ids.map((id) => [id, [{ write: { [`${id}.txt`]: id }, writePorts: `${id}.ports`, sleep: 500 }]])));
    const run = await r.cli(['run', '--parallel', '2']);
    expect(run.status, run.out).toBe(0);
    expect(ids.map((id) => onMain(r, id).status)).toEqual(['done', 'done', 'done']);
    expect(ids.map((id) => onMain(r, id).version).sort()).toEqual(['1.0.1', '1.0.2', '1.0.3']);
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2\nv1.0.3');
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
    expect(r.read('LOG.md').match(/^### 1\.0\.\d/gm)).toEqual(['### 1.0.3', '### 1.0.2', '### 1.0.1', '### 1.0.0']);
    expect(run.out).toContain('moved while');
    expect(run.out).toMatch(/\[T-00\d\] /);
    expect(run.out).toContain('released: released as');
    expect(worktrees(r)).toBe(1);
    expect(r.git('branch', '--list', 'stub/*')).toBe('');
    expect(r.read('.claude/worktrees/installs.txt')).toBe('xxx');
    const ports = ids.map((id) => JSON.parse(r.git('show', `main:${id}.ports`)) as Record<string, string>);
    // The range with the reserved port is never used, and tickets running together do not share one.
    expect(ports[0]!.FACTORY_PORT_BASE).not.toBe(ports[1]!.FACTORY_PORT_BASE);
    for (const env of ports) {
      expect(Number(env.FACTORY_PORT_BASE)).toBeGreaterThanOrEqual(41010);
      expect(env.FACTORY_PORT_WEB).toBe(env.FACTORY_PORT_BASE);
    }
    expect(r.read('.cache/ticket-runs/T-001/attempt-1.prompt.txt')).toContain('This checkout has its own ports, 410');
  });

  it('sends a conflicting ticket back to its branch and lets the others finish', { timeout: 120_000 }, async () => {
    const r = make();
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3), r.ticket(4, { dependsOn: ['T-002'] })];
    r.plan({
      [ids[0]!]: [{ write: { 'same.txt': 'one' } }],
      [ids[1]!]: [{ write: { 'same.txt': 'two' }, sleep: 3000 }],
      [ids[2]!]: [{ status: 'blocked', write: { 'half.txt': 'half' } }],
    });
    const run = await r.cli(['run', '--parallel', '3']);
    expect(run.status, run.out).toBe(1);
    expect(onMain(r, ids[0]!).status).toBe('done');
    expect(r.git('show', 'main:same.txt')).toBe('one');
    expect(r.git('tag', '--list')).toBe('v1.0.1');
    expect(run.out).toContain('T-002  stopped: T-002 was not released: stub/T-002 conflicts with main in:');
    expect(run.out).toContain('T-003  stopped: Stopped at T-003');
    expect(run.out).toContain('T-004  not run: waits on T-002');
    expect(r.readTicket(ids[1]!, tree(r, ids[1]!))).toMatchObject({ status: 'in-progress' });
    expect(r.read('same.txt', tree(r, ids[1]!))).toBe('two');
    expect(r.read('half.txt', tree(r, ids[2]!))).toBe('half');
    expect(r.git('status', '--porcelain')).toBe('');
    const doctor = await r.cli(['doctor']);
    expect(doctor.out).toContain('Left by a run that stopped: T-002');
  });

  it('gives a ticket to only one of two runs started together', { timeout: 90_000 }, async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': '1' }, sleep: 6000 }] });
    const runs = await Promise.all([r.cli(['run', id, '--parallel', '1']), r.cli(['run', id, '--parallel', '1'])]);
    const out = runs.map((run) => run.out).join('\n---\n');
    expect(runs.map((run) => run.status).sort(), out).toEqual([0, 1]);
    expect(out).toContain('taken: T-001 is being run by another process');
    expect(onMain(r, id).version).toBe('1.0.1');
  });

  it('merges after-merge branches without conflicts and leaves the release to `release`', { timeout: 90_000 }, async () => {
    const r = make({ config: { release: { when: 'after-merge' } } });
    const ids = [r.ticket(1), r.ticket(2)];
    r.plan(Object.fromEntries(ids.map((id) => [id, [{ write: { [`${id}.txt`]: id }, sleep: 500 }]])));
    const run = await r.cli(['run', '--parallel', '2']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('merged into main; release it with factory release');
    expect((await r.cli(['release'])).status).toBe(0);
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2');
  });

  it('stops its children on Ctrl-C, keeps their work and resumes it', { timeout: 120_000 }, async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'half.txt': 'half' }, hang: true }, { write: { 'rest.txt': 'rest' } }] });
    const child = spawn(process.execPath, [CLI, 'run', '--parallel', '2'], { cwd: r.dir, env: r.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    const closed = new Promise<number | null>((done) => { child.once('close', done); });
    await until(() => r.exists('half.txt', tree(r, id)));
    child.kill('SIGINT');
    expect(await closed, out).toBe(130);
    expect(out).toContain('interrupted: stopped');
    expect(r.read('half.txt', tree(r, id))).toBe('half');
    expect((await r.cli(['status'])).out).toContain('T-001  stopped');
    const resumed = await r.cli(['run', '--parallel', '2']);
    expect(resumed.status, resumed.out).toBe(0);
    expect(resumed.out).toContain('Resuming in');
    expect(r.git('show', 'main:half.txt')).toBe('half');
    expect(r.git('show', 'main:rest.txt')).toBe('rest');
  });
});
