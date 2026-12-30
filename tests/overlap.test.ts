/** Tickets that meet: edits on main during a run, two runs that want one file, and conflicts given to the agent. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { allRuns } from '../src/cli/status.ts';
import { loadConfig } from '../src/config/load.ts';
import { createContext } from '../src/context.ts';
import { uiState } from '../src/state/state.ts';
import { CLI, tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (config: RepoOptions['config'] = {}) => {
  const repo = tempRepo({ config, files: { 'src/shared.ts': 'one\n' } });
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const until = async (check: () => boolean) => {
  for (let i = 0; i < 600 && !check(); i++) await sleep(50);
  expect(check()).toBe(true);
};
const SHARED = 'src/shared.ts';
const starts = { startHere: [SHARED] };
const context = (r: Repo) => createContext(r.dir, loadConfig(r.dir), r.env);
const tree = (r: Repo, id: string) => join(r.dir, '.claude', 'worktrees', `ticket-${id}`);
/** A run of its own, as the board starts one. */
const go = (r: Repo, id: string) => r.cli(['run', id, '--rerun', '--parallel', '1']);
const wrote = (r: Repo, id: string, file: string, text: string) => until(() => existsSync(join(tree(r, id), file)) && r.read(file, tree(r, id)) === text);
/** The file a stub agent waits for before it ends, and the moment a test lets it. */
const signal = (r: Repo) => join(r.root, 'go-on');
const goOn = (r: Repo) => r.write('go-on', '', r.root);
const passes = (out: string) => out.split('Gate passed').length - 1;
const backups = (r: Repo) => r.git('for-each-ref', '--format=%(refname)', 'refs/factory');

/** T-001 lands a change to the shared file while T-002, already at work, makes another. */
async function conflict(r: Repo, second: object[]) {
  const [a, b] = [r.ticket(1), r.ticket(2)];
  r.plan({ [a]: [{ write: { [SHARED]: 'two\n' } }], [b]: [{ write: { [SHARED]: 'three\n', 'b.txt': 'b' }, waitFor: signal(r) }, ...second] });
  const late = go(r, b);
  await wrote(r, b, SHARED, 'three\n');
  const first = await go(r, a);
  expect(first.status, first.out).toBe(0);
  goOn(r);
  return late;
}

describe.concurrent('ticket edits on main during a run', { timeout: 120_000 }, () => {
  const edit = async (config: RepoOptions['config']) => {
    const r = make(config);
    const [a, b] = [r.ticket(1), r.ticket(2)];
    r.plan({ [a]: [{ write: { 'a.txt': 'a' }, waitFor: signal(r) }] });
    const run = go(r, a);
    await wrote(r, a, 'a.txt', 'a');
    const file = `docs/tickets/${b}-sample.json`;
    r.write(file, r.read(file).replace('"Sample 2"', '"Edited"'));
    goOn(r);
    const { status, out } = await run;
    expect(status, out).toBe(0);
    expect(r.git('show', `main:${file}`)).toContain('"Edited"');
    expect(r.git('show', 'main:a.txt')).toBe('a');
    expect(r.git('status', '--porcelain')).toBe('');
    return out;
  };

  it('are committed before the merge, without another gate', async () => {
    expect(passes(await edit({}))).toBe(1);
  });

  it('run the gate again with release.gateAfterTicketEdits', async () => {
    expect(passes(await edit({ release: { gateAfterTicketEdits: true } }))).toBe(2);
  });

  it('leave a person\'s other changes alone, and the merge stops', async () => {
    const r = make();
    const a = r.ticket(1);
    r.plan({ [a]: [{ write: { 'a.txt': 'a' }, waitFor: signal(r) }] });
    const run = go(r, a);
    await wrote(r, a, 'a.txt', 'a');
    r.write(SHARED, 'mine\n');
    goOn(r);
    const { status, out } = await run;
    expect(status).toBe(1);
    expect(out).toContain('has uncommitted changes');
    expect(r.read(SHARED)).toBe('mine\n');
  });
});

describe.concurrent('two runs that want the same file', { timeout: 120_000 }, () => {
  it('take turns when started at the same moment', async () => {
    const r = make();
    const ids = [r.ticket(1, starts), r.ticket(2, starts)];
    r.git('status'); // Pushes the tickets before both runs begin.
    r.plan(Object.fromEntries(ids.map((id) => [id, [{ write: { [SHARED]: id }, waitFor: signal(r) }]])));
    const runs = Promise.all(ids.map((id) => go(r, id)));
    await until(() => allRuns(context(r)).some((run) => run.waits));
    goOn(r);
    const both = await runs;
    const out = both.map((one) => one.out).join('\n');
    expect(both.map(({ status }) => status), out).toEqual([0, 0]);
    expect(out).toMatch(/T-00\d waits for T-00\d, which another run is building: both change src\/shared\.ts\./);
  });

  it('wait for a file the other changed without naming it, say so, and stop at once', async () => {
    const r = make();
    const [a, b] = [r.ticket(1), r.ticket(2, starts)];
    r.plan({ [a]: [{ write: { [SHARED]: 'two\n' }, waitFor: signal(r) }] });
    const one = go(r, a);
    await wrote(r, a, SHARED, 'two\n');
    const child = spawn(process.execPath, [CLI, 'run', b, '--rerun', '--parallel', '1'], { cwd: r.dir, env: r.env });
    let out = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { out += String(data); });
    const ended = new Promise((done) => child.once('close', done));
    await until(() => out.includes(`${b} waits for ${a}`));
    await until(() => allRuns(context(r)).some((run) => run.waits));
    const state = uiState(context(r));
    expect(state.runs.find(({ ticket }) => ticket === b)).toMatchObject({ state: 'running', waits: { id: a, path: SHARED } });
    expect(state.tickets.find(({ id }) => id === b)).toMatchObject({ live: `waiting for ${a}, which works on ${SHARED} too`, can: [] });
    child.kill('SIGINT');
    expect(await ended, out).toBe(130);
    expect(existsSync(tree(r, b))).toBe(false);
    expect(allRuns(context(r)).filter((run) => run.waits)).toEqual([]);
    goOn(r);
    expect((await one).status).toBe(0);
  });
});

describe.concurrent('git.conflictRounds', { timeout: 120_000 }, () => {
  const on = { git: { conflictRounds: 1 } };

  it('is off by default: the ticket goes back to its branch for a person', async () => {
    const r = make();
    const { status, out } = await conflict(r, [{ write: { [SHARED]: 'both\n' } }]);
    expect(status).toBe(1);
    expect(out).toContain('T-002 was not released: stub/T-002 conflicts with main in:');
    expect(r.read(SHARED, tree(r, 'T-002'))).toBe('three\n');
    expect(backups(r)).toBe('');
  });

  it('gives the conflict to the agent, refuses markers left behind, and releases the result', async () => {
    const r = make(on);
    const { status, out } = await conflict(r, [{}, { write: { [SHARED]: 'both\n' } }]);
    expect(status, out).toBe(0);
    expect(out).toContain('stub/T-002 conflicts with main in src/shared.ts; giving it to the agent.');
    expect(out).toContain('conflict markers are left in src/shared.ts');
    expect(r.git('show', `main:${SHARED}`)).toBe('both');
    expect(r.git('show', 'main:b.txt')).toBe('b');
    expect(r.git('tag', '--list')).toBe('v1.0.1\nv1.0.2');
    expect(r.read('LOG.md').match(/^### 1\.0\.\d/gm)).toEqual(['### 1.0.2', '### 1.0.1', '### 1.0.0']);
    expect(backups(r)).toBe('');
  });

  it('keeps the branch as it was when the agent does not settle it', async () => {
    const r = make(on);
    const { status, out } = await conflict(r, [{ status: 'blocked' }]);
    expect(status, out).not.toBe(0);
    const [ref, ...more] = backups(r).split('\n');
    expect(more).toEqual([]);
    expect(r.git('show', `${ref}:${SHARED}`)).toBe('three');
    expect(r.git('show', `main:${SHARED}`)).toBe('two');
  });

  it('also when a stopped ticket is run again on a main that moved', async () => {
    const r = make(on);
    const [a, b] = [r.ticket(1), r.ticket(2)];
    r.plan({ [a]: [{ write: { [SHARED]: 'two\n' } }], [b]: [{ status: 'blocked', write: { [SHARED]: 'three\n' } }, { write: { [SHARED]: 'both\n' } }] });
    await go(r, b);
    expect((await go(r, a)).status).toBe(0);
    const { status, out } = await go(r, b);
    expect(status, out).toBe(0);
    expect(r.git('show', `main:${SHARED}`)).toBe('both');
  });
});
