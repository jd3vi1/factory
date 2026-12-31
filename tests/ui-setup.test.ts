/** Settings, the doctor, cost and a restart, as the board offers them. */
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { restartArgs } from '../src/cli/ui.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { joinWords, splitWords } from '../src/settings/settings.ts';
import { perform } from '../src/ui/setup.ts';
import type { Host } from '../src/ui/host.ts';
import { CLI, tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
const open: Ui[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((ui) => ui.close()));
  for (const child of children.splice(0)) {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* Ended, as it should. */ }
  }
  repo.done();
});

const gate = [{ name: 'check', run: ['node', 'check.mjs'], report: 'plain' }];

async function serve(config: Record<string, unknown> = {}) {
  repo = tempRepo({ remote: false, config: { gate, ...config }, files: { '.gitignore': '.factory/\n', 'other.txt': 'one\n' } });
  const ui = await startUi(repo.context(), { port: 0 });
  open.push(ui);
  return ui;
}
type Said = { status: number; message?: string; error?: string; committed?: boolean };
async function post(ui: Pick<Ui, 'port' | 'key'>, body: unknown): Promise<Said> {
  const origin = `http://127.0.0.1:${ui.port}`;
  const response = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui.key! }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as object };
}
const get = async <T>(ui: Ui, path: string) => await (await fetch(`http://127.0.0.1:${ui.port}${path}`)).json() as T;

type Settings = { version: string; groups: { fields: { key: string; value: unknown; isDefault: boolean; ask?: string }[] }[]; fixed: { key: string }[] };
const read = async (ui: Ui) => {
  const answer = await get<Settings>(ui, '/api/settings');
  return { ...answer, fields: new Map(answer.groups.flatMap(({ fields }) => fields).map((field) => [field.key, field])) };
};
const save = async (ui: Ui, changes: Record<string, unknown>, version?: string) =>
  post(ui, { action: 'settings', version: version ?? (await read(ui)).version, changes });
const config = () => repo.read('factory.config.json');
const commits = () => repo.git('rev-list', '--count', 'HEAD');

describe('settings', () => {
  it('shows values from the file, else the defaults, and no field that would break what exists', async () => {
    const ui = await serve();
    const { fields, fixed } = await read(ui);
    expect(fields.get('git.mode')).toMatchObject({ value: 'merge', isDefault: false, ask: expect.any(String) as string });
    expect(fields.get('agents.limits.stopAt')).toMatchObject({ value: 95, isDefault: true });
    expect(fields.get('budget.unit')).toMatchObject({ value: 'usd', isDefault: true });
    expect(fields.get('gate')!.value).toBe('check [report=plain]: node check.mjs');
    expect([...fields.keys()].filter((key) => /^(paths|project\.ticket)/.test(key))).toEqual([]);
    expect(fixed.map(({ key }) => key)).toContain('paths');
  });

  it('refuses without writing: unknown keys, an old version and values that do not hold', async () => {
    const ui = await serve();
    const before = config(), count = commits();
    const { version } = await read(ui);
    const refusals: [Record<string, unknown>, number, string][] = [
      [{ 'project.ticketPrefix': 'X' }, 400, 'cannot be changed here'],
      [{ '__proto__.polluted': 'x' }, 400, 'cannot be changed here'],
      [{ 'agents.limits.stopAt': -1 }, 400, 'agents.limits.stopAt'],
      [{ 'agents.limits.stopAt': 'ninety' }, 400, 'not a value'],
      [{ 'git.mode': 'sideways' }, 400, 'git.mode'],
      [{ 'review.agent': 'nobody/x' }, 400, 'Not saved'],
      [{ 'designs.folder': 'designs' }, 400, 'designs.command'],
      [{ gate: 'no colon here' }, 400, 'line 1'],
      [{ gate: 'a: node\na: node' }, 400, 'used twice'],
      [{ gate: 'a: node "open' }, 400, 'quote'],
      [{ gate: 'a [colour=red]: node' }, 400, 'is not one of'],
      [{ quickCheck: 'a [report=plain]: node' }, 400, 'is not one of maxSeconds'],
      [{ quickCheck: 'a [maxSeconds=soon]: node' }, 400, 'quickCheck'],
      [{ afterRelease: 'a [maxSeconds=5]: node' }, 400, 'take no keys'],
      // One bad change holds back the good one beside it.
      [{ 'agents.limits.stopAt': 90, 'agents.maxMinutes': 0.5 }, 400, 'agents.maxMinutes'],
    ];
    for (const [changes, status, words] of refusals) {
      expect(await save(ui, changes, version), JSON.stringify(changes)).toMatchObject({ status, error: expect.stringContaining(words) as string });
    }
    expect(await save(ui, { 'agents.limits.stopAt': 90 }, 'old')).toMatchObject({ status: 409, error: expect.stringContaining('changed meanwhile') as string });
    expect(config()).toBe(before);
    expect(commits()).toBe(count);
    expect(await save(ui, { 'git.mode': 'merge' }, version)).toMatchObject({ message: 'Nothing changed.' });
    expect(await save(ui, { gate: 'check [report=plain]: node check.mjs' }, version)).toMatchObject({ message: 'Nothing changed.' });
    expect(commits()).toBe(count);
  });

  it('keeps order, other keys, indentation and mode, and commits that file alone', async () => {
    const ui = await serve();
    writeFileSync(join(repo.dir, 'factory.config.json'), `${JSON.stringify(JSON.parse(config()), null, 4)}\n`);
    chmodSync(join(repo.dir, 'factory.config.json'), 0o640);
    repo.git('commit', '--quiet', '-am', 'reindent');
    repo.write('other.txt', 'two\n');
    repo.write('staged.txt', 'new\n');
    repo.git('add', 'staged.txt');
    const keys = Object.keys(JSON.parse(config()) as object);
    expect(await save(ui, { 'agents.limits.stopAt': 90, gate: 'check [report=plain]: node check.mjs\nwords: node -e "a b" \'c "d"\'' }))
      .toMatchObject({ status: 200, committed: true, message: 'Saved and committed: Stop starting at, Checks before a release.' });
    const saved = JSON.parse(config()) as { gate: { name: string; run: string[] }[]; agents: unknown };
    expect(Object.keys(saved)).toEqual([...keys, 'agents']);
    expect(saved.gate).toEqual([...gate, { name: 'words', run: ['node', '-e', 'a b', 'c "d"'] }]);
    expect(config()).toMatch(/^\{\n {4}"project"/);
    expect(config().endsWith('}\n')).toBe(true);
    expect(statSync(join(repo.dir, 'factory.config.json')).mode & 0o777).toBe(0o640);
    expect(repo.git('log', '-1', '--format=%s')).toBe('Settings: Stop starting at, Checks before a release');
    expect(repo.git('show', '--name-only', '--format=', 'HEAD')).toBe('factory.config.json');
    expect(repo.git('status', '--porcelain')).toBe('M other.txt\nA  staged.txt'); // The helper trims the first line.

    // null puts the default back, and takes the emptied objects with it.
    expect(await save(ui, { 'agents.limits.stopAt': null })).toMatchObject({ committed: true });
    // Runs in progress take this for factory's own move of main, and go on.
    expect(readFileSync(join(repo.dir, '.git/factory/main-moves'), 'utf8').trim().split('\n').at(-1)).toBe(repo.git('rev-parse', 'main'));
    expect(JSON.parse(config())).not.toHaveProperty('agents');
    expect((await read(ui)).fields.get('agents.limits.stopAt')).toMatchObject({ value: 95, isDefault: true });
  });

  it('saves without committing when the checkout is not ready, and says what to run', async () => {
    const ui = await serve();
    const count = commits();
    const kept = async (why: string) => {
      const said = await save(ui, { 'agents.maxMinutes': Math.floor(Math.random() * 1000) + 100 });
      expect(said).toMatchObject({ status: 200, committed: false, message: expect.stringContaining(why) as string });
      expect(said.message).toContain('git commit --only -m "Settings: Longest agent run" -- factory.config.json');
      expect(commits()).toBe(count);
    };
    repo.git('switch', '--quiet', '-c', 'side');
    await kept('main is not checked out');
    repo.git('checkout', '--quiet', 'factory.config.json');
    repo.git('switch', '--quiet', 'main');
    repo.write('.git/MERGE_HEAD', `${repo.git('rev-parse', 'HEAD')}\n`);
    await kept('a Git operation is in progress');
    repo.git('merge', '--quit');
    await kept('already had changes');
  });

  it('offers the routes, asks only when one is turned on, and reads OpenCode’s model names', async () => {
    const ui = await serve();
    const { fields } = await read(ui);
    for (const agent of ['claude', 'codex', 'agy']) {
      expect(fields.get(`agents.through.${agent}`)).toMatchObject({ value: 'direct', isDefault: true, askWhen: 'opencode', ask: expect.any(String) as string });
    }
    expect(fields.get('agents.opencode.live')).toMatchObject({ value: false });
    expect(await save(ui, { 'review.agent': 'opencode/flash/high' })).toMatchObject({ status: 400, error: expect.stringContaining('opencode/flash#high') as string });
    expect(await save(ui, { 'review.agent': 'opencode/deepseek/x#high', 'agents.through.codex': 'opencode', 'agents.default': 'opencode' })).toMatchObject({ committed: true });
    expect(JSON.parse(config())).toMatchObject({ agents: { default: 'opencode', through: { codex: 'opencode' } }, review: { agent: 'opencode/deepseek/x#high' } });
  });

  it('writes command words so that they read back as they were', () => {
    const words = ['node', '-e', 'a b', 'it\'s "x" \\y', '', 'C:\\dir', "'", '"'];
    expect(splitWords(joinWords(words))).toEqual(words);
  });
});

describe('doctor', () => {
  it('lists the checks without the project\'s path, and repairs', async () => {
    const ui = await serve();
    type Health = { checks: { name: string; state: string; text: string; fix: string | null }[]; fixable: boolean };
    const before = await get<Health>(ui, '/api/doctor');
    expect(before.checks).toContainEqual({ name: 'Settings file', state: 'ok', text: 'factory.config.json is valid', fix: null });
    expect(before.checks.find(({ name }) => name === 'Ignored folders')).toMatchObject({ state: 'warn', fix: 'factory doctor --fix' });
    expect(before.fixable).toBe(true);
    expect(JSON.stringify(before)).not.toContain(repo.dir);
    expect(await post(ui, { action: 'doctor-fix' })).toMatchObject({ status: 200, message: expect.stringContaining('commit them') as string });
    expect((await get<Health>(ui, '/api/doctor')).checks.find(({ name }) => name === 'Ignored folders')).toMatchObject({ state: 'ok' });
  }, 60_000);
});

describe('usage', () => {
  it('totals the runs with units apart, by period, agent and ticket', async () => {
    const ui = await serve();
    const run = (startedAt: string, unit: 'usd' | 'credits' | null, amount: number, outcome = 'Check passed') => ({
      startedAt, provider: 'stub', agent: 'stub', model: 'echo', effort: 'low', outcome, seconds: 60, promptBytes: 1, tokens: null,
      cost: unit && { amount, unit, source: 'reported', basis: 'test' },
    });
    repo.ticket(1, { agentUsage: [run('2026-01-05T10:00:00Z', 'usd', 1, 'Failed check'), run('2026-01-13T10:00:00Z', 'usd', 2)] });
    repo.ticket(2, { agentUsage: [run('2026-01-14T10:00:00Z', 'credits', 7), run('2026-01-14T11:00:00Z', null, 0)] });
    const found = await get<Record<string, unknown>>(ui, '/api/usage');
    expect(found).toMatchObject({
      runs: 4, seconds: 240, unpriced: 1, by: 'week', since: '2026-01-05T10:00:00Z',
      costs: { usd: { amount: 3 }, credits: { amount: 7 } },
      periods: [{ start: '2026-01-12', runs: 3 }, { start: '2026-01-05', runs: 1 }],
      agents: [{ agent: 'stub', model: 'echo', runs: 4, first: { tickets: 2, passed: 1 } }],
      dearest: { usd: [{ id: 'T-001' }], credits: [{ id: 'T-002' }] },
      changes: [], rules: [],
    });
  });
});

describe('restart', () => {
  it('is refused while runs go, and where nothing can restart', async () => {
    await serve();
    const ctx = repo.context();
    const host = (running: number, restart?: () => void) => ({ ctx, jobs: { running: () => running }, restart }) as unknown as Host;
    let asked = 0;
    await expect(perform(host(1, () => asked++), { action: 'restart' })).rejects.toThrow('Wait for it to end.');
    await expect(perform(host(0), { action: 'restart' })).rejects.toThrow('factory ui');
    expect(asked).toBe(0);
    expect(await perform(host(0, () => asked++), { action: 'restart' })).toMatchObject({ message: expect.stringContaining('Restarting') as string });
    expect(asked).toBe(1);
  });

  it('keeps the command, but for --open, on the port in use', () => {
    expect(restartArgs(['ui', '--open', '--port', '1', '--read-only'], 5)).toEqual(['ui', '--read-only', '--port=5']);
    expect(restartArgs(['ui', '--port=1', '--allow-host', 'a.test'], 5)).toEqual(['ui', '--allow-host', 'a.test', '--port=5']);
  });

  it('starts the board again on its port with its key, twice, and ends with its parent', async () => {
    await serve();
    const child = spawn(process.execPath, [CLI, 'ui'], { cwd: repo.dir, env: repo.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    children.push(child);
    let printed = '';
    child.stdout!.on('data', (chunk) => { printed += chunk; });
    child.stderr!.on('data', (chunk) => { printed += chunk; });
    const started = async (times: number) => {
      await expect.poll(() => printed.match(/Board at /g)?.length ?? 0, { timeout: 20_000 }).toBe(times);
      const [, port, key] = [...printed.matchAll(/127\.0\.0\.1:(\d+)\/#key=([\w-]+)/g)].at(-1)!;
      return { port: Number(port), key: key! };
    };
    const first = await started(1);
    for (const times of [2, 3]) {
      expect(await post(first, { action: 'restart' })).toMatchObject({ status: 200 });
      expect(await started(times)).toEqual(first);
    }
    const ended = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    expect(await ended).toBe(0);
    await expect(fetch(`http://127.0.0.1:${first.port}/`)).rejects.toThrow();
    expect(printed).not.toContain('FACTORY_UI_KEY');
  }, 60_000);
});
