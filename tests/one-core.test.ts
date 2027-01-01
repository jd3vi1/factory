/** What the board can do, the command line can do: editing, settings, stopping a run and agents' usage. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerRunning } from '../src/cli/live.ts';
import { factoryCli } from '../src/cli/specs.ts';
import { lockHolder, tryLock, type Owner } from '../src/lock/lock.ts';
import { locksDir, ticketLockName } from '../src/lock/runner.ts';
import { answerLive } from '../src/live/run.ts';
import { howEnded, interruptRun } from '../src/runner/stop.ts';
import { writeStatus, type RunStatus } from '../src/runner-status/status.ts';
import { actionNames } from '../src/ui/actions.ts';
import * as commands from '../src/ui/commands.ts';
import * as live from '../src/ui/live.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import * as setup from '../src/ui/setup.ts';
import { CLI, tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

vi.mock('../src/live/run.ts', async (original) => ({ ...await original<object>(), answerLive: vi.fn() }));

const repos: Repo[] = [], boards: Ui[] = [];
afterEach(async () => {
  await Promise.all(boards.splice(0).map((ui) => ui.close()));
  for (const repo of repos.splice(0)) repo.done();
});
function make(options: RepoOptions = {}): Repo {
  const repo = tempRepo({ remote: false, files: { '.gitignore': '.cache/\n.claude/\n' }, ...options });
  repos.push(repo);
  return repo;
}
const says = (r: Repo, id: string, over: Partial<RunStatus> = {}) => writeStatus(join(r.dir, r.context().config.paths.runs, id), {
  ticket: id, provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z',
  lastOutputAt: '2026-01-01T10:01:00.000Z', phase: 'agent', branch: `stub/${id}`, worktree: r.dir, ...over,
});
async function until(check: () => boolean, what: () => string): Promise<void> {
  for (let i = 0; i < 800; i++) {
    if (check()) return;
    await sleep(50);
  }
  throw new Error(`Waited too long: ${what()}`);
}

describe('one core, two faces', () => {
  it('has a command for everything the board can do', () => {
    /** Undefined: only means something on the board itself. */
    const by: Record<string, string | undefined> = {
      answer: 'answer', accept: 'accept', approve: 'approve', split: 'split', changes: 'changes', note: 'note', move: 'move', recommend: 'recommend',
      create: 'new', edit: 'edit', run: 'run', design: 'design', stop: 'stop', 'stop-run': 'stop', handover: 'handoff',
      draft: 'draft', import: 'import', merge: 'merge', release: 'release', gate: 'gate', verify: 'verify', 'verify-main': 'verify-main', sync: 'sync', 'review-add': 'review', notify: 'notify',
      settings: 'settings', 'doctor-fix': 'doctor', 'live-open': 'live', 'live-answer': 'answer',
      // Its list of runs, its own retries, and the board's own process.
      dismiss: undefined, forget: undefined, restart: undefined, 'update-look': undefined, update: undefined,
    };
    const all = [...actionNames, ...[commands, setup, live].flatMap(({ actions }) => Object.keys(actions))];
    expect(all.filter((name) => !(name in by)), 'give these a command, or say here why they need none').toEqual([]);
    const known = factoryCli(make().context()).commands.map(({ name }) => name);
    expect(Object.values(by).filter((name) => name && !known.includes(name))).toEqual([]);
  });
});

describe('new and edit', () => {
  it('writes only what is given, keeps ticks, and refuses what the board refuses', async () => {
    const r = make();
    const made = await r.cli(['new', 'bug', 'P1', 'Search', 'Find', 'accents', '--what', 'People type them.', '--criterion', 'It finds é', '--criterion', 'It finds ü', '--ready']);
    expect(made.status, made.out).toBe(0);
    const file = 'docs/tickets/T-001-find-accents.json';
    const read = () => JSON.parse(r.read(file)) as Record<string, unknown> & { criteria: { checked: boolean; text: string }[] };
    expect(read()).toMatchObject({ status: 'ready', what: 'People type them.', criteria: [{ checked: false, text: 'It finds é' }, { text: 'It finds ü' }] });
    r.write(file, r.read(file).replace('"checked": false', '"checked": true'));
    const two = r.ticket(2, { dependsOn: ['T-001'] });

    const edited = await r.cli(['edit', '1', '--title', 'Find any letter', '--add-criterion', 'It is quick']);
    expect(edited.status, edited.out).toBe(0);
    expect(read()).toMatchObject({ title: 'Find any letter', type: 'bug', priority: 'P1', what: 'People type them.',
      criteria: [{ checked: true, text: 'It finds é' }, { checked: false, text: 'It finds ü' }, { checked: false, text: 'It is quick' }] });

    const before = r.read(file);
    for (const [args, words] of [
      [[], 'Say what to change'], [['--type', 'poem'], 'Type must be one of'], [['--priority', 'P9'], 'Priority must be one of'], [['--title', ' '], 'one line'],
      [['--depends', '2'], 'already waits for T-001'], [['--depends', '1'], 'cannot depend on itself'], [['--depends', '77'], 'No ticket 77'],
    ] as [string[], string][]) {
      const refused = await r.cli(['edit', '1', ...args]);
      expect([refused.status, refused.out], args.join(' ')).toEqual([1, expect.stringContaining(words)]);
    }
    expect(r.read(file)).toBe(before);

    expect((await r.cli(['edit', two, '--depends', ''])).status).toBe(0);
    expect(r.readTicket(two)).not.toHaveProperty('dependsOn');
    // Its work has begun: a run holds the ticket to what it started with.
    r.git('branch', `stub/${two}`);
    expect((await r.cli(['edit', two, '--title', 'Other'])).status).toBe(1);
  });

  it('leaves a ticket alone while a run writes it, except for what agents do', () => {
    const r = make();
    const id = r.ticket(1);
    says(r, id);
    expect(() => r.tickets('changes', id, 'Smaller')).toThrow('T-001 is being run');
    expect(() => r.tickets('recommend', id, 'claude/opus', 'Hard')).toThrow('T-001 is being run');
    expect(r.tickets('note', id, 'Halfway')).toContain('Noted');
    says(r, id, { phase: 'finished' });
    expect(r.tickets('recommend', id, 'claude/opus', 'Hard')).toContain('opus');
  });
});

describe('settings', () => {
  it('lists, explains, changes, commits and puts back', async () => {
    const r = make();
    const all = await r.cli(['settings']);
    expect(all.out).toMatch(/git\.mode\s+merge/);
    const listed = JSON.parse((await r.cli(['settings', '--json'])).stdout) as { groups: { fields: { key: string }[] }[] };
    expect(listed.groups.flatMap(({ fields }) => fields.map(({ key }) => key))).toContain('gate');
    expect((await r.cli(['settings', 'git.mode'])).out).toContain('One of: local, merge, pr.');

    const saved = await r.cli(['settings', 'gate', 'check: node check.mjs', 'words: node -e "a b"']);
    expect(saved.out).toContain('Saved and committed: Checks before a release.');
    expect(saved.out).toContain('These commands run on this computer');
    const config = () => JSON.parse(r.read('factory.config.json')) as Record<string, unknown>;
    expect(config().gate).toEqual([{ name: 'check', run: ['node', 'check.mjs'] }, { name: 'words', run: ['node', '-e', 'a b'] }]);
    expect(r.git('log', '-1', '--format=%s')).toBe('Settings: Checks before a release');
    expect((await r.cli(['settings', 'agents.limits.handoff', 'codex', 'agy'])).status).toBe(0);
    expect((await r.cli(['settings', 'runner.keepAwake', 'off'])).status).toBe(0);
    // An emptied list is the default again, not a list of nothing.
    expect((await r.cli(['settings', 'notify.on', 'review'])).status).toBe(0);
    expect((await r.cli(['settings', 'notify.on', ''])).status).toBe(0);
    expect(config()).not.toHaveProperty('notify');
    expect(config()).toMatchObject({ agents: { limits: { handoff: ['codex', 'agy'] } }, runner: { keepAwake: false } });
    expect((await r.cli(['settings', 'runner.keepAwake', '--default'])).status).toBe(0);
    expect(config()).not.toHaveProperty('runner');

    const before = r.read('factory.config.json');
    for (const [args, words] of [
      [['paths.tickets', 'x'], 'is not a setting this changes'], [['git.mode', 'sideways'], 'Not saved'], [['agents.maxMinutes', 'long'], 'takes a number'],
      [['plainWords', 'maybe'], 'takes on or off'], [['git.mode', 'pr', '--default'], 'not both'], [['--default'], 'Name the setting'],
    ] as [string[], string][]) {
      const refused = await r.cli(['settings', ...args]);
      expect([refused.status, refused.out], args.join(' ')).toEqual([1, expect.stringContaining(words)]);
    }
    expect(r.read('factory.config.json')).toBe(before);
  });
});

describe('stop', () => {
  it('stops one ticket of a run started elsewhere, keeps its work and lets the others go on', { timeout: 120_000 }, async () => {
    const r = make();
    const [one, two] = [r.ticket(1), r.ticket(2)];
    r.plan({ [one]: [{ write: { 'half.txt': 'half' }, hang: true }], [two]: [{ write: { 'two.txt': 'two' }, waitFor: join(r.root, 'go') }] });
    const child = spawn(process.execPath, [CLI, 'run', '--parallel', '2'], { cwd: r.dir, env: r.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { out += chunk.toString(); });
    const ended = new Promise((resolve) => child.once('close', resolve));
    const tree = join(r.dir, '.claude/worktrees', `ticket-${one}`);
    await until(() => r.exists('half.txt', tree), () => out);
    const stopped = await r.cli(['stop', '1']);
    expect([stopped.status, stopped.out]).toEqual([0, expect.stringContaining('Stopped T-001. The work so far is kept.')]);
    expect(child.exitCode).toBeNull();
    r.write('go', '', r.root);
    await ended;
    expect(r.read('half.txt', tree)).toBe('half');
    expect(r.git('show', 'main:two.txt'), out).toBe('two');
    expect(await r.cli(['stop', '1'])).toMatchObject({ status: 1, out: expect.stringContaining('T-001 is not being run') as string });
  });

  it('stops during the checks before anything is merged, and says so when a run had finished', { timeout: 120_000 }, async () => {
    const slow = "import { existsSync, writeFileSync } from 'node:fs';\nwriteFileSync(process.env.GATE_MARK, 'x');\nfor (let i = 0; i < 40 && !existsSync(process.env.GATE_GO); i++) await new Promise((r) => setTimeout(r, 100));\n";
    // Leading a group of its own, as from a terminal or side by side, and sharing one, as from a script.
    await Promise.all([[['--parallel', '1'], true], [[], true], [[], false]].map(async ([args, detached]) => {
      const r = make({ files: { '.gitignore': '.cache/\n.claude/\n', 'check.mjs': slow } });
      const id = r.ticket(1), mark = join(r.root, 'mark');
      r.plan({ [id]: [{ write: { 'a.txt': 'a' } }] });
      const before = r.git('rev-parse', 'main');
      const child = spawn(process.execPath, [CLI, 'run', id, ...args as string[]], { cwd: r.dir, env: { ...r.env, GATE_MARK: mark, GATE_GO: join(r.root, 'go') }, stdio: 'ignore', detached: detached as boolean });
      const ended = new Promise((resolve) => child.once('close', resolve));
      await until(() => r.exists('mark', r.root), () => 'the checks did not start');
      const stopped = await r.cli(['stop', id]);
      await ended;
      expect([stopped.status, stopped.out]).toEqual([0, expect.stringContaining('Stopped T-001.')]);
      expect([r.git('rev-parse', 'main'), r.git('tag', '--list')]).toEqual([before, '']);
    }));

    const r = make(), id = r.ticket(1), owner = { pid: process.pid } as Owner;
    for (const [phase, ended] of [['stopped', 'stopped'], ['finished', 'finished'], ['waiting for you', 'waiting']]) {
      says(r, id, { phase });
      expect(howEnded(r.context(), id, owner)).toBe(ended);
    }
  });

  it('touches no process it is not sure of', () => {
    const r = make();
    const id = r.ticket(1), ctx = r.context();
    const kill = vi.spyOn(process, 'kill');
    const signals = () => kill.mock.calls.filter(([, signal]) => signal !== 0);
    // A record says it runs, but nobody holds the ticket: its number may be another program's by now.
    says(r, id);
    expect(() => interruptRun(ctx, id)).toThrow('is not being run');
    // Held by a parallel run that has not handed it to the ticket's own process yet.
    says(r, id, { pid: 2 ** 22 + 1 });
    const lock = tryLock(locksDir(ctx), ticketLockName(id));
    expect(lockHolder(locksDir(ctx), ticketLockName(id))?.pid).toBe(process.pid);
    expect(() => interruptRun(ctx, id)).toThrow('just starting');
    if ('release' in lock) lock.release();
    says(r, id, { waits: { id: 'T-002', path: 'a.ts' } });
    expect(() => interruptRun(ctx, id)).toThrow('waits for T-002');
    expect(signals()).toEqual([]);
    kill.mockRestore();
  });

  it('is offered by the board for a run it did not start', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'half.txt': 'half' }, hang: true }] });
    const child = spawn(process.execPath, [CLI, 'run', id, '--parallel', '1'], { cwd: r.dir, env: r.env, stdio: 'ignore' });
    const ended = new Promise((resolve) => child.once('close', resolve));
    await until(() => r.exists('half.txt', join(r.dir, '.claude/worktrees', `ticket-${id}`)), () => 'the agent did not start');
    const ui = await startUi(r.context(), { port: 0 });
    boards.push(ui);
    const origin = `http://127.0.0.1:${ui.port}`;
    const answer = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui.key! }, body: JSON.stringify({ action: 'stop-run', id }) });
    expect([answer.status, await answer.json()]).toEqual([200, { message: 'Stopping T-001. The work so far is kept.' }]);
    await ended;
  }, 60_000);
});

describe('agents and answers', () => {
  it('shows what a branch changes', async () => {
    const r = make();
    const id = r.ticket(1);
    expect((await r.cli(['diff', id])).out).toContain('T-001 has no work on a branch.');
    r.git('switch', '--quiet', '-c', `stub/${id}`);
    r.write('one.txt', 'one\n');
    r.commit('one');
    r.git('switch', '--quiet', 'main');
    expect((await r.cli(['diff', id])).out).toMatch(/stub\/T-001\s+one\.txt {2}\+1 -0/);
    expect((await r.cli(['diff', id, 'one.txt'])).out).toContain('+one');
    expect(await r.cli(['diff', id, 'LOG.md'])).toMatchObject({ status: 1, out: expect.stringContaining('is not among the files') as string });
  });

  it('says which agents can take work', async () => {
    const r = make();
    const said = await r.cli(['agents']);
    expect([said.status, said.out]).toEqual([0, expect.stringContaining('Claude Code (claude): not installed')]);
    expect(JSON.parse((await r.cli(['agents', '--json'])).stdout)).toContainEqual(expect.objectContaining({ id: 'codex', state: 'missing' }));
  });

  it('answers a run that asks while it works, and leaves other questions to the ticket', async () => {
    const r = make();
    const id = r.ticket(1), ctx = r.context();
    expect(await answerRunning(ctx, id, 'Blue')).toBe(false);
    says(r, id, { live: { session: 'ses_invented' }, question: { id: 'q1', text: 'Which colour?', options: [], askedAt: '2026-01-01T10:01:00.000Z' } as unknown as RunStatus['question'] });
    vi.mocked(answerLive).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await answerRunning(ctx, '1', 'Blue')).toBe(true);
    expect(answerLive).toHaveBeenCalledWith({ gitDir: join(r.dir, '.git'), session: 'ses_invented', question: 'q1', answer: 'Blue' });
    await expect(answerRunning(ctx, '1', 'Red')).rejects.toThrow('settled meanwhile');

    // What it asks can be read, a choice is answered by its name, and nothing empty is sent.
    says(r, id, { live: { session: 'ses_invented' }, question: { id: 'q2', text: 'Which colour?', options: [{ value: 'b', label: 'Blue' }], askedAt: '2026-01-01T10:01:00.000Z' } });
    expect((await r.cli(['status'])).out).toMatch(/asks: Which colour\?\n\s+- Blue\n\s+answer: \S.* answer T-001 "<text>"/);
    vi.mocked(answerLive).mockClear().mockResolvedValueOnce(true);
    await expect(answerRunning(ctx, '1', ' ')).rejects.toThrow('Say what to answer');
    expect(answerLive).not.toHaveBeenCalled();
    await answerRunning(ctx, '1', 'blue');
    expect(answerLive).toHaveBeenCalledWith(expect.objectContaining({ question: 'q2', answer: 'b' }));
  });
});
