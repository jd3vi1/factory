/** The newer pieces inside real runs: release modes, quick check, stalls, ids, status and setup. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openCheckout } from '../src/runner/checkout.ts';
import { pendingReleases, selectTicket } from '../src/runner/select.ts';
import { nextTicket } from '../src/tickets/queue.ts';
import { loadTickets } from '../src/tickets/store.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos) repo.done(); });
function make(options?: RepoOptions) {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
}
const outcomes = (r: Repo, id: string) => r.readTicket(id).agentUsage?.map(({ outcome }) => outcome);
const local = { git: { mode: 'local' } };

describe.concurrent('release modes', () => {
  it('leaves a local release on its branch and does not run the ticket again', async () => {
    const r = make({ config: local });
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ write: { 'one.txt': 'one' } }], [two]: [{ write: { 'two.txt': 'two' } }] });
    const main = r.git('rev-parse', 'main');
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('git merge --no-ff stub/T-001');
    expect(r.git('rev-parse', 'main')).toBe(main);
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.git('tag', '--list')).toBe('');
    expect(r.git('show', 'stub/T-001:docs/tickets/T-001-sample.json')).toContain('"status": "done"');
    // What the queue, `next` and a run by name read, asked directly: each CLI start costs seconds on a busy machine.
    const ctx = r.context();
    const held = () => pendingReleases(ctx, loadTickets(ctx));
    expect(nextTicket(ctx, loadTickets(ctx), undefined, { includeBacklog: true, held: held() })?.id).toBe(two);
    expect(() => selectTicket(ctx, openCheckout(ctx, { ticketId: one }), undefined)).toThrow('T-001 is finished on stub/T-001');
    const second = await r.cli(['run', '--once']);
    expect(second.status, second.out).toBe(0);
    expect(second.out).toContain('Skipping T-001 (Sample 1): finished on stub/T-001');
    expect(second.out).toContain('git merge --no-ff stub/T-002');
    expect(selectTicket(ctx, openCheckout(ctx, {}), undefined)).toBeUndefined();
  });

  it('pushes the branch for a pull request and says how to open one', async () => {
    const r = make({ config: { git: { mode: 'pr' } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'one.txt': 'one' } }] });
    // No gh on this PATH: only git and node.
    const bin = join(r.root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec ${execFileSync('/usr/bin/env', ['which', 'git'], { encoding: 'utf8' }).trim()} "$@"\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'node'), `#!/bin/sh\nexec ${process.execPath} "$@"\n`, { mode: 0o755 });
    const run = await r.cli(['run', '--once'], { PATH: `${bin}:/bin` });
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('no pull request was opened');
    expect(r.remoteGit('rev-parse', 'refs/heads/stub/T-001')).toBe(r.git('rev-parse', 'stub/T-001'));
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
  });

  it('runs a local batch in a worktree and keeps both branches', async () => {
    const r = make({ config: local });
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ write: { 'one.txt': 'one' } }], [two]: [{ write: { 'two.txt': 'two' } }] });
    const run = await r.cli(['run', '1,2', '--worktree']);
    expect(run.status, run.out).toBe(0);
    expect(r.git('branch', '--list', 'stub/*').split('\n')).toHaveLength(2);
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
  });
});

describe.concurrent('during a run', () => {
  it('sends a failed quick check back to the agent before the gate', async () => {
    const r = make({ config: { quickCheck: [{ name: 'quick', run: ['node', '-e', "process.exit(require('node:fs').existsSync('typo.txt') ? 1 : 0)"] }] } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'typo.txt': 'x' } }, { remove: ['typo.txt'], write: { 'ok.txt': 'y' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Quick check failed at quick');
    expect(outcomes(r, id)).toEqual(['Quick check failed', 'Check passed']);
  });

  it('stops a quiet agent as stalled and retries', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'half.txt': 'half' }, hang: true }, { write: { 'rest.txt': 'rest' } }] });
    const run = await r.cli(['run', '--once'], { FACTORY_STUB_IDLE_MS: '1500' });
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('stalled: no output for');
    expect(outcomes(r, id)).toEqual(['Stalled', 'Check passed']);
    expect(r.git('show', 'main:half.txt')).toBe('half');
  });

  it('marks the agent\'s environment and records what the run is doing', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ writeEnv: 'env.txt' }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.read('env.txt')).toBe('1');
    const status = await r.cli(['status', '--json']);
    expect(JSON.parse(status.stdout)).toMatchObject([{ ticket: id, phase: 'finished', provider: 'stub', state: 'finished' }]);
    expect((await r.cli(['status'])).out).toContain('T-001  finished · ');
  });

  it('suggests nothing from one run, and closes a ticket without a version', async () => {
    const r = make({ remote: false });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'a.txt': 'a' } }] });
    await r.cli(['run', '--once']);
    expect((await r.cli(['usage', '--suggest'])).out).toContain('too few to compare');
    r.ticket(2);
    const moved = await r.cli(['move', '2', 'done']);
    expect(moved.status, moved.out).toBe(0);
    expect((await r.cli(['next', '--brief'])).status).toBe(0);
  });
});

describe.concurrent('ticket ids', () => {
  it('stay above every branch and worktree, uncommitted files included', async () => {
    const r = make();
    r.ticket(1);
    r.git('switch', '--quiet', '-c', 'side');
    r.write('docs/tickets/T-007-side.json', '{}');
    r.commit('side ticket');
    r.git('switch', '--quiet', 'main');
    const tree = `${r.root}/tree`;
    r.git('worktree', 'add', '--quiet', tree, '-b', 'other');
    r.write('docs/tickets/T-009-draft.json', '{}', tree);
    const made = await r.cli(['new', 'chore', 'P3', 'E', 'Next one']);
    expect(made.out).toContain('T-010-next-one.json');
    r.git('worktree', 'remove', '--force', tree);
    r.git('push', '--quiet', 'origin', 'side');
    r.git('branch', '-D', 'side');
    expect((await r.cli(['new', 'chore', 'P3', 'E', 'After that'])).out).toContain('T-011-after-that.json');
  });
});

describe.concurrent('a new project', () => {
  async function setUp(remote: boolean) {
    const r = make();
    const dir = join(r.root, 'fresh-app');
    mkdirSync(dir);
    r.sh(dir, 'init', '--quiet', '--initial-branch=main');
    r.identify(dir);
    if (remote) {
      r.sh(r.root, 'init', '--quiet', '--bare', '--initial-branch=main', 'fresh.git');
      r.sh(dir, 'remote', 'add', 'origin', join(r.root, 'fresh.git'));
    }
    const made = await r.cli(['init', '--yes', '--json'], {}, dir);
    expect(made.status, made.out).toBe(0);
    if (remote) {
      const config = JSON.parse(r.read('factory.config.json', dir)) as { git?: object };
      r.write('factory.config.json', JSON.stringify({ ...config, git: { ...config.git, mode: 'merge' } }, null, 2), dir);
    }
    r.commit('set up', dir);
    if (remote) r.sh(dir, 'push', '--quiet', 'origin', 'main');
    const checked = await r.cli(['doctor', '--json'], {}, dir);
    const errors = (JSON.parse(checked.stdout) as { ok: boolean; level: string; message: string }[]).filter((c) => !c.ok && c.level === 'error');
    expect(errors).toEqual([]);
    expect(checked.status).toBe(0);
    const ticket = readdirSync(join(dir, 'docs/tickets')).find((file) => file.includes('-001-'))!;
    const id = ticket.slice(0, ticket.indexOf('-001-') + 4);
    r.plan({ [id]: [{ write: { 'CONTRIBUTING.md': '# Contributing\n' }, ticketFile: `docs/tickets/${ticket}` }] });
    const run = await r.cli(['run', '--once', '--provider', 'stub'], {}, dir);
    expect(run.status, run.out).toBe(0);
    return { r, dir, id, run };
  }

  it('is set up, healthy and finishes its example ticket in local mode', async () => {
    const { r, dir, id, run } = await setUp(false);
    expect(run.out).toContain(`git merge --no-ff stub/${id}`);
    expect(r.sh(dir, 'show', `stub/${id}:CONTRIBUTING.md`)).toBe('# Contributing');
    expect((await r.cli(['upgrade'], {}, dir)).out).toContain('up to date');
  });

  it('does the same against a remote in merge mode', async () => {
    const { r, dir, id, run } = await setUp(true);
    expect(run.out).toContain(`${id} was merged into main and pushed to origin.`);
    expect(r.sh(join(r.root, 'fresh.git'), 'rev-parse', 'main')).toBe(r.sh(dir, 'rev-parse', 'main'));
  });
});

describe.concurrent('the gate after a quick check', () => {
  const ran = (step: string) => ['node', '-e', `require('node:fs').appendFileSync('../${step}.txt', 'x')`];
  const config = {
    gate: [{ name: 'lint', run: ran('lint') }, { name: 'test', run: ran('test') }],
    quickCheck: [{ name: 'lint', run: ran('lint') }],
  };

  it('skips a step the quick check just passed, and tells the agent to run it', async () => {
    const r = make({ config });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('lint: passed in the quick check');
    expect(r.read('../lint.txt')).toBe('x');
    expect(r.read('../test.txt')).toBe('x');
    expect(r.read(`.cache/ticket-runs/${id}/attempt-1.prompt.txt`)).toContain('Before returning ready, run these once: `node -e ');
  });

  const changed = (more: object = {}) => ({ name: 'changed', run: ['node', '-e', "require('node:fs').writeFileSync('../changed.txt', process.argv.slice(1).sort().join())", '{changed}'], ...more });

  it('gives a step the files the ticket changed, without the runner\'s own edits or deleted ones', async () => {
    const r = make({ config: { quickCheck: [changed()] }, files: { 'old.txt': 'x' } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'src/a b.txt': 'x' }, remove: ['old.txt'] }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.read('../changed.txt')).toBe('src/a b.txt');
    // Its focused checks cover this, so the agent is not told to run it too.
    expect(r.read(`.cache/ticket-runs/${id}/attempt-1.prompt.txt`)).not.toContain('{changed}');
  });

  it('leaves a step out when no file is there to name', async () => {
    const r = make({ config: { quickCheck: [changed()] }, files: { 'old.txt': 'x' } });
    r.plan({ [r.ticket(1)]: [{ remove: ['old.txt'] }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.exists('../changed.txt')).toBe(false);
  });

  it('stops a step at its limit with all it started, and leaves it to the gate', async () => {
    // The step starts a program of its own, which would write the file after the limit.
    const slow = ['node', '-e', "if (require('node:fs').existsSync('../once')) { require('node:fs').writeFileSync('../gate.txt', 'x'); process.exit(0) } require('node:fs').writeFileSync('../once', ''); require('node:child_process').spawnSync('node', ['-e', 'setTimeout(() => require(\\'node:fs\\').writeFileSync(\\'../late.txt\\', \\'x\\'), 2500)'])"];
    const r = make({ config: { gate: [{ name: 'slow', run: slow }], quickCheck: [{ name: 'slow', run: slow, maxSeconds: 1 }] } });
    r.plan({ [r.ticket(1)]: [{ write: { 'feature.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('stopped after 1s, its limit; left to the gate');
    expect(r.read('../gate.txt')).toBe('x');
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(r.exists('../late.txt')).toBe(false);
  });

  it('runs the step again when a file changed after it passed', async () => {
    const config = {
      gate: [{ name: 'lint', run: ran('lint') }],
      quickCheck: [{ name: 'lint', run: ran('lint') }, { name: 'build', run: ['node', '-e', "require('node:fs').writeFileSync('built.txt', 'b')"] }],
    };
    const r = make({ config });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.read('../lint.txt')).toBe('xx');
  });
});
