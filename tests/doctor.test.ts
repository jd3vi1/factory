import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { doctor, type Check, type DoctorConfig, type DoctorDeps, type DoctorTicket } from '../src/doctor/doctor.ts';
import { init } from '../src/init/init.ts';
import { START } from '../src/init/managed.ts';
import { defaultExec } from '../src/init/system.ts';
import { commit, envWith, git, project, readJson, tempDir, write } from './init-fixtures.ts';

const BOARD = 'docs/tickets/BOARD.md';
const ticket = (id: string, extra: Partial<DoctorTicket> & Record<string, unknown> = {}) =>
  ({ id, title: `Title ${id}`, status: 'ready', created: '2026-01-15', recommended: { agent: 'claude' }, ...extra });

/** Stand-ins for the runner's modules: the config is the file plus defaults, tickets are the JSON files. */
let installed: string | undefined;
afterAll(() => { if (installed) rmSync(installed, { recursive: true, force: true }); });

function setup(config: Partial<DoctorConfig> = {}) {
  // Installed and committed once; every test after that works on a copy.
  const root = installed ? join(tempDir(), 'demo-app') : project({ '.gitkeep': '' });
  if (installed) cpSync(installed, root, { recursive: true, verbatimSymlinks: true });
  const env = { PATH: `${envWith('claude').PATH}:/usr/bin:/bin` };
  if (!installed) init(root, { yes: true, env, prefix: 'T', today: '2026-01-15' });
  const deps: DoctorDeps = {
    env,
    exec: defaultExec,
    loadConfig: (dir) => {
      const file = readJson(dir, 'factory.config.json');
      return {
        ...file,
        project: file.project,
        paths: { tickets: 'docs/tickets', board: BOARD, guide: 'AGENTS.md' },
        git: { main: 'main', remote: 'origin', mode: 'local' },
        gate: file.gate,
        agents: { default: 'claude' },
        ...config,
      } as DoctorConfig;
    },
    loadTickets: (dir) => readdirSync(join(dir, 'docs/tickets')).filter((file) => file.endsWith('.json'))
      .map((file) => ({ ...(readJson(dir, `docs/tickets/${file}`) as DoctorTicket), file })),
    renderBoard: (tickets) => tickets.map((t) => `${t.id} ${t.status}\n`).join(''),
    provider: (id) => (id === 'claude' ? { bin: 'claude' } : undefined),
  };
  const add = (id: string, extra: Parameters<typeof ticket>[1] = {}, name = `title-${id.toLowerCase()}`) =>
    write(root, { [`docs/tickets/${id}-${name}.json`]: ticket(id, extra) });
  const check = (id: string, options = {}) => {
    const found = doctor(root, deps, options).find((c) => c.id === id);
    if (!found) throw new Error(`no check ${id}`);
    return found;
  };
  if (!installed) {
    doctor(root, deps, { fix: true });
    commit(root, 'set up');
    installed = mkdtempSync(join(tmpdir(), 'factory-installed-'));
    cpSync(root, installed, { recursive: true, verbatimSymlinks: true });
  }
  return { root, deps, add, check };
}

const failing = (check: Check, message: RegExp) => {
  expect(check.ok).toBe(false);
  expect(check.message).toMatch(message);
};

describe('doctor', () => {
  it('passes on a fresh install once the board is written', () => {
    const { root, deps } = setup();
    expect(doctor(root, deps).filter((check) => !check.ok)).toEqual([]);
  });

  it('checks the CLIs a route needs, the OpenCode version and other free models', () => {
    const plain = setup();
    expect(doctor(plain.root, plain.deps).map(({ id }) => id).filter((id) => /opencode|free|codex/.test(id))).toEqual([]);

    const routed = setup({ agents: { default: 'claude', through: { codex: 'opencode' }, models: { opencode: { mine: 'opencode/other-free', own: 'deepseek/x' } } } });
    let version = 'opencode v2.6.7';
    const bin = envWith('opencode').PATH!;
    const deps: DoctorDeps = {
      ...routed.deps,
      exec: (command, args, cwd) => (command === 'opencode' ? { status: 0, stdout: version } : defaultExec(command, args, cwd)),
      provider: (id) => ({ bin: id, ...id === 'opencode' && { models: ['opencode/built-in-free'] } }),
    };
    routed.add('T-007', { recommended: { agent: 'opencode', model: 'opencode/big-pickle' } });
    routed.add('T-008', { recommended: { agent: 'opencode', model: 'opencode/built-in-free' } });
    const found = () => Object.fromEntries(doctor(routed.root, deps).map((check) => [check.id, check]));

    failing(found()['agent-codex']!, /runs through OpenCode, whose CLI \("opencode"\) was not found/);
    expect(found()['agent-codex']!.fix).toContain('agents.through.codex');
    expect(found()['opencode-version']).toBeUndefined();
    failing(found()['free-models']!, /other-free, opencode\/big-pickle$/);

    deps.env = { PATH: `${bin}:${deps.env!.PATH}` };
    expect(found()['agent-codex']!.ok).toBe(true);
    expect(found()['opencode-version']).toMatchObject({ ok: true, message: expect.stringContaining('tested version') as string });
    version = 'opencode v2.9.0';
    expect(found()['opencode-version']).toMatchObject({ ok: true, message: 'OpenCode 2.9.0; factory is tested with 2.6.7' });
    version = '1.4.3';
    failing(found()['opencode-version']!, /too old/);
  });

  it('stops at an invalid config', () => {
    const { root, deps } = setup();
    const checks = doctor(root, { ...deps, loadConfig: () => { throw new Error('gate: required'); } });
    expect(checks).toEqual([expect.objectContaining({ id: 'config', ok: false, level: 'error', message: 'gate: required' })]);
  });

  it('reports a ticket that does not parse', () => {
    const { root, check } = setup();
    write(root, { 'docs/tickets/T-002-bad.json': '{' });
    failing(check('tickets'), /JSON/);
  });

  it('reports an id used twice', () => {
    const { add, check } = setup();
    expect(check('ids').ok).toBe(true);
    add('T-001', {}, 'another');
    failing(check('ids'), /T-001/);
  });

  it('reports one id naming different tickets on two branches, but not a renamed ticket', () => {
    const { root, add, check } = setup();
    add('T-002', { title: 'Same work' }, 'same-work');
    commit(root);
    git(root, 'switch', '-qc', 'side');
    git(root, 'mv', 'docs/tickets/T-002-same-work.json', 'docs/tickets/T-002-renamed.json');
    commit(root);
    git(root, 'switch', '-q', 'main');
    expect(check('id-branches').ok).toBe(true);

    git(root, 'switch', '-qc', 'other');
    unlinkSync(join(root, 'docs/tickets/T-002-same-work.json'));
    add('T-002', { title: 'Different work' }, 'different-work');
    commit(root);
    git(root, 'switch', '-q', 'main');
    failing(check('id-branches'), /T-002: .*different-work\.json in branch other/);
  });

  it('sees an uncommitted ticket in another worktree', () => {
    const { root, add, check } = setup();
    add('T-002');
    commit(root);
    const other = join(tempDir(), 'tree');
    git(root, 'worktree', 'add', '-q', '-b', 'side', other);
    add('T-003');
    write(other, { 'docs/tickets/T-003-theirs.json': ticket('T-003', { title: 'Theirs' }) });
    failing(check('id-branches'), /T-003-theirs\.json in worktree/);
  });

  it('reports a stale board and can rewrite it', () => {
    const { root, add, check } = setup();
    add('T-002');
    failing(check('board'), /out of date/);
    expect(check('board', { fix: true }).ok).toBe(true);
    expect(readFileSync(join(root, BOARD), 'utf8')).toContain('T-002 ready');
  });

  it('reports open tickets without a recommendation', () => {
    const { add, check } = setup();
    add('T-002', { status: 'done', recommended: undefined });
    expect(check('recommendations').ok).toBe(true);
    add('T-003', { recommended: undefined });
    failing(check('recommendations'), /: T-003$/);
  });

  it('reports missing and circular dependencies', () => {
    const { add, check } = setup();
    add('T-002', { dependsOn: ['T-001'] });
    expect(check('depends').ok).toBe(true);
    add('T-003', { dependsOn: ['T-009'] });
    failing(check('depends'), /T-009, which does not exist/);
    add('T-003', { dependsOn: ['T-004'] });
    add('T-004', { dependsOn: ['T-003'] });
    failing(check('depends'), /cycle: T-003 -> T-004 -> T-003/);
  });

  it('reports gate and quickCheck commands that do not exist', () => {
    const { check } = setup({ quickCheck: [['no-such-tool']], gate: [{ name: 'x', run: ['./missing.sh'] }] });
    failing(check('commands'), /"\.\/missing\.sh", "no-such-tool"/);
  });

  it('warns about an agent that is unknown, not installed or signed out', () => {
    const { root, deps, add, check } = setup();
    expect(check('agent-claude').ok).toBe(true);
    add('T-002', { recommended: { agent: 'other' } });
    failing(check('agent-other'), /not a known agent/);
    const one = (provider: DoctorDeps['provider']) => doctor(root, { ...deps, provider }).find((c) => c.id === 'agent-claude')!;
    failing(one(() => ({ bin: 'nowhere' })), /was not found/);
    const signedOut = one(() => ({ bin: 'claude', signedIn: () => false }));
    failing(signedOut, /not signed in/);
    expect(signedOut.level).toBe('warning');
    expect(one(() => ({ bin: 'claude', signedIn: () => undefined })).ok).toBe(true);
  });

  it('reports a folder that is not a repository, or has no main branch', () => {
    const { root, check } = setup();
    git(root, 'branch', '-m', 'trunk');
    failing(check('git'), /no "main" branch/);
    rmSync(join(root, '.git'), { recursive: true });
    failing(check('git'), /not a Git repository/);
  });

  it('checks that the Git mode can work', () => {
    const at = (mode: 'merge' | 'pr', push?: boolean) => setup({ git: { main: 'main', remote: 'origin', mode, push } });
    failing(at('merge').check('git-mode'), /no "origin" remote/);
    expect(at('merge', false).check('git-mode').ok).toBe(true);

    const { root, deps, check } = at('pr');
    failing(check('git-mode'), /no "origin" remote/);
    git(root, 'remote', 'add', 'origin', 'https://example.com/demo.git');
    failing(check('git-mode'), /not on GitHub/);
    git(root, 'remote', 'set-url', 'origin', 'https://github.com/example/demo.git');
    // Without the system folders: some machines have gh there.
    failing(doctor(root, { ...deps, env: envWith('claude') }).find((c) => c.id === 'git-mode')!, /gh CLI/);
    const withGh = { ...deps, env: { PATH: `${envWith('gh', 'claude').PATH}:/usr/bin:/bin` } };
    expect(doctor(root, withGh).find((c) => c.id === 'git-mode')!.ok).toBe(true);
  });

  it('recommends releasing after the merge where unmerged branches would share a version', () => {
    const version = { source: 'package.json' };
    failing(setup({ version, release: { when: 'in-run' } }).check('release'), /same version/);
    expect(setup({ version, release: { when: 'after-merge' } }).check('release').ok).toBe(true);
    expect(setup({ release: { when: 'in-run' } }).check('release').ok).toBe(true);
    expect(setup({ version, release: { when: 'in-run' }, git: { main: 'main', remote: 'origin', mode: 'merge' } }).check('release').ok).toBe(true);
  });

  it('reports ports that clash', () => {
    expect(setup({ ports: { reserved: [3000], probe: { a: 4000 }, perRun: { base: 5000, size: 10 } } }).check('ports').ok).toBe(true);
    const { check } = setup({ ports: { reserved: [3000, 5001], probe: { a: 3000, b: 5009 }, perRun: { base: 5000, size: 10 } } });
    failing(check('ports'), /"a" \(3000\) is reserved.*reserved port 5001.*"b" \(5009\)/);
  });

  it('reports stale and broken managed blocks, and repairs what it safely can', () => {
    const { root, check } = setup();
    const guide = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    write(root, { 'AGENTS.md': guide.replace('Work is tracked', 'Old words') });
    failing(check('managed'), /out of date/);
    expect(check('managed', { fix: true }).ok).toBe(true);
    write(root, { 'AGENTS.md': '# Ours\n' });
    failing(check('managed'), /missing its factory block/);
    expect(check('managed', { fix: true }).ok).toBe(true);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8').startsWith('# Ours\n\n' + START)).toBe(true);
    write(root, { 'AGENTS.md': `${START}\n` });
    failing(check('managed', { fix: true }), /Broken factory markers/);
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).toBe(`${START}\n`);
  });

  it('writes a tickets README that is not there', () => {
    const { root, check } = setup();
    rmSync(join(root, 'docs/tickets/README.md'));
    failing(check('managed'), /docs\/tickets\/README\.md is missing its factory block/);
    expect(check('managed', { fix: true }).ok).toBe(true);
    expect(readFileSync(join(root, 'docs/tickets/README.md'), 'utf8')).toContain(START);
  });

  it('asks for Git 2.38 only where conflicts go to an agent', () => {
    const { deps, root } = setup({ git: { main: 'main', remote: 'origin', mode: 'merge', conflictRounds: 1 } });
    const version = (said: string) => doctor(root, { ...deps, exec: (...args) => (args[1][0] === '--version' ? { ...defaultExec(...args), stdout: said } : defaultExec(...args)) })
      .find(({ id }) => id === 'git-version');
    expect(version('git version 2.38.0')?.ok).toBe(true);
    failing(version('git version 2.37.4')!, /2\.37\.4 cannot give conflicts to an agent/);
    expect(doctor(root, setup().deps).some(({ id }) => id === 'git-version')).toBe(false);
  });

  it('accepts a tickets README the project wrote', () => {
    const { root, check } = setup();
    write(root, { 'docs/tickets/README.md': 'Ours.\n' });
    expect(check('managed').ok).toBe(true);
  });

  it('reports and adds missing ignore entries', () => {
    const { root, check } = setup();
    write(root, { '.gitignore': 'dist\n' });
    failing(check('gitignore'), /\.worktrees/);
    expect(check('gitignore', { fix: true }).ok).toBe(true);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('dist\n.cache/ticket-runs/\n.worktrees/\n');
  });

  it('warns about finished and deleted worktrees only', () => {
    const { root, check } = setup();
    const trees = tempDir();
    git(root, 'worktree', 'add', '-q', '-b', 'fresh', join(trees, 'fresh'));
    expect(check('worktrees').ok).toBe(true);
    write(root, { 'more.txt': 'x' });
    commit(root);
    const found = check('worktrees');
    failing(found, /fresh/);
    expect(found.level).toBe('warning');
    write(join(trees, 'fresh'), { 'unsaved.txt': 'x' });
    expect(check('worktrees').ok).toBe(true);
    rmSync(join(trees, 'fresh'), { recursive: true });
    failing(check('worktrees'), /fresh/);
  });
});
