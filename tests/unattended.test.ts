/** Budgets, unattended runs, their summary and the checks on main, with the stub agent. */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { estimateAttempt } from '../src/budget/estimate.ts';
import { entries, record, spent } from '../src/budget/ledger.ts';
import { SESSION_ENV, startSession } from '../src/budget/session.ts';
import type { Ticket } from '../src/tickets/schema.ts';
import { latestSummary, type Summary } from '../src/unattended/summary.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

/** Read directly; the first test covers the `summary` command. */
const summaryOf = (r: Repo): Summary => latestSummary(r.context());
const sessions = (r: Repo) => join(r.dir, '.cache/ticket-runs/sessions');
const step = (name: string) => [{ write: { [name]: name } }];

// Each test drives several whole runs, which outlast the default limit on a busy machine.
describe.concurrent('factory run --unattended', { timeout: 90_000 }, () => {
  it('goes past a ticket that needs a person and reports it', async () => {
    const r = make();
    const [one, two, three] = [r.ticket(1), r.ticket(2), r.ticket(3)];
    r.plan({ [one!]: step('one.txt'), [two!]: [{ status: 'blocked', handoff: 'Which format?' }], [three!]: step('three.txt') });
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(2);
    expect(r.git('show', 'main:one.txt')).toBe('one.txt');
    expect(r.git('show', 'main:three.txt')).toBe('three.txt');
    expect(r.git('branch', '--show-current')).toBe('main');
    const summary = summaryOf(r);
    expect(summary.tickets.map(({ id, outcome }) => [id, outcome])).toEqual([[one, 'released'], [two, 'needs-person'], [three, 'released']]);
    expect(summary.tickets[1]).toMatchObject({ question: 'Which format?', where: expect.stringContaining('stub/T-002') as string });
    expect(summary).toMatchObject({ exitCode: 2, firstPassRate: 2 / 3, untouchedRate: 1 });
    expect(summary.medianReleaseSeconds).not.toBeNull();
    expect((await r.cli(['summary'])).out).toContain('## Waiting for a person\n\n- T-002: Which format?');

    // The next run reads the stopped ticket's record from its worktree and runs no agent on it.
    const again = await r.cli(['run', '--unattended']);
    expect(again.status, again.out).toBe(2);
    expect(again.out).toContain('Leaving T-002: Which format?');
    expect((summaryOf(r)).tickets).toMatchObject([{ id: two, attempts: 0 }]);
  });

  it('stops at the budget, counting attempts with no recorded cost by estimate', async () => {
    const r = make({ config: { budget: { perRun: 5, assume: 2 } } });
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3)];
    r.plan({ [ids[0]!]: step('a'), [ids[1]!]: step('b'), [ids[2]!]: step('c') });
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(3);
    expect(run.out).toContain('counting the estimate, ≈$2.00');
    expect(run.out).toContain('The budget of $5.00 does not cover it: $4.00 is spent');
    expect(r.readTicket(ids[2]!).agentUsage).toBeUndefined();
    const summary = summaryOf(r);
    expect(summary.tickets.map(({ outcome }) => outcome)).toEqual(['released', 'released', 'skipped']);
    const [session] = readdirSync(sessions(r));
    expect(entries(join(sessions(r), session!))).toMatchObject([{ amount: 2, state: 'spent', estimated: true }, { amount: 2 }]);
  });

  it('stops when two tickets in a row cannot be started', async () => {
    const r = make();
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3)];
    // The next release's tag is taken, so every ticket is refused before its agent.
    r.git('tag', 'v1.0.1');
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(1);
    const summary = summaryOf(r);
    expect(summary.stopped).toBe('Two tickets in a row could not be started.');
    expect(summary.tickets.map(({ id, outcome, attempts }) => [id, outcome, attempts])).toEqual([[ids[0], 'failed', 0], [ids[1], 'failed', 0]]);
  });

  it('leaves each release on its branch in local mode, and does not build it twice', async () => {
    const r = make({ config: { git: { mode: 'local' } } });
    const [one, two] = [r.ticket(1), r.ticket(2)];
    r.plan({ [one!]: step('one.txt'), [two!]: step('two.txt') });
    const base = r.git('rev-parse', 'main');
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(0);
    expect(r.git('rev-parse', 'main')).toBe(base);
    expect(r.git('show', 'stub/T-001:one.txt')).toBe('one.txt');
    expect((summaryOf(r)).tickets).toMatchObject([
      { id: one, outcome: 'waiting-merge', where: 'stub/T-001', attempts: 1, firstPass: true },
      { id: two, outcome: 'waiting-merge', where: 'stub/T-002', attempts: 1 },
    ]);
    const again = await r.cli(['run', '--unattended']);
    expect(again.status, again.out).toBe(0);
    expect((summaryOf(r)).tickets).toMatchObject([{ outcome: 'waiting-merge', attempts: 0 }, { outcome: 'waiting-merge', attempts: 0 }]);
  });

  it('refuses to overlap another unattended run, and has no summary before the first', async () => {
    const r = make();
    expect((await r.cli(['summary'])).out).toContain('No unattended run has written a summary yet');
    r.write('.cache/ticket-runs/.gitignore', '*\n');
    r.write('.cache/ticket-runs/unattended.lock', String(process.pid));
    const run = await r.cli(['run', '--unattended']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('Another unattended run');
  });
});

describe.concurrent('factory run --budget', () => {
  it('stops before the ticket it cannot cover, leaving main checked out', async () => {
    const r = make({ config: { budget: { assume: 3 } } });
    const id = r.ticket(1);
    r.plan({ [id]: step('a') });
    const run = await r.cli(['run', '--once', '--budget', '1']);
    expect(run.status, run.out).toBe(3);
    expect(run.out).toContain('likely to cost up to $3.00');
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.git('branch', '--list', 'stub/*')).toBe('');
  });

  it('does not retry past the budget', async () => {
    const r = make({ config: { budget: { perTicket: 3, assume: 2 } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'bad.txt': 'x' } }, { remove: ['bad.txt'] }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(3);
    expect(run.out).toContain('per-ticket budget of $3.00');
    expect(r.readTicket(id).agentUsage).toHaveLength(1);
  });

  it('counts nothing when no budget is set', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: step('a') });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    expect(existsSync(sessions(r))).toBe(false);
    expect(existsSync(join(r.dir, '.claude/worktrees/verify-main'))).toBe(false);
  });
});

describe('estimates and the ledger', () => {
  it('never lets two processes hold more than the budget between them', async () => {
    const r = make({ remote: false, config: { budget: { perRun: 12, assume: 1 } } });
    const session = startSession(r.context(), { unit: 'usd', perRun: 12, assume: 1 });
    const source = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);
    // Each takes and settles attempts until it is refused, both at once.
    const script = `
      import { loadConfig } from ${source('config/load.ts')};
      import { createContext } from ${source('context.ts')};
      import { hold } from ${source('budget/session.ts')};
      const root = process.cwd();
      const ctx = createContext(root, loadConfig(root), process.env);
      ctx.log = () => {};
      let taken = 0;
      try {
        for (; taken < 100; taken++) hold(ctx, 'T-001', { provider: 'stub', model: 'm', effort: 'low' }).settle({ amount: 1, unit: 'usd' }, true);
      } catch (error) {
        if (error.exitCode !== 3) throw error;
      }
      console.log(taken);
    `;
    const writer = () => promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { cwd: r.dir, env: { ...r.env, [SESSION_ENV]: session.dir } });
    const taken = (await Promise.all([writer(), writer()])).map(({ stdout }) => Number(stdout));
    expect(taken[0]! + taken[1]!).toBe(12);
    expect(entries(session.dir)).toHaveLength(12);
    expect(spent(session.dir, 'usd')).toBe(12);
  });

  const attempt = (amount: number, extra: object = {}) => ({ provider: 'claude', model: 'm', effort: 'high', outcome: 'Check passed', cost: { amount, unit: 'usd' }, ...extra });
  const board = (...agentUsage: object[]) => [{ agentUsage }] as unknown as Ticket[];
  const setup = { provider: 'claude', model: 'm', effort: 'high' };
  const fallback = { amount: 9, basis: 'budget.assume' };

  it('takes the median and 80th percentile of the closest attempts, in one unit', () => {
    const found = estimateAttempt(board(...[1, 2, 3, 4, 5].map((n) => attempt(n)), attempt(100, { cost: { amount: 100, unit: 'credits' } })), setup, 'usd', fallback);
    expect(found).toMatchObject({ median: 3, samples: 5 });
    expect(found.p80).toBeCloseTo(4.2);
    const wider = estimateAttempt(board(attempt(1), attempt(1, { effort: 'low' }), attempt(1, { effort: 'low' })), setup, 'usd', fallback);
    expect(wider.basis).toBe('3 past attempts by claude m');
  });

  it('uses the stated fallback with too few samples', () => {
    const found = estimateAttempt(board(attempt(1), attempt(2)), setup, 'usd', fallback);
    expect(found).toMatchObject({ p80: 9, samples: 0 });
    expect(found.basis).toContain('fewer than 3 past attempts');
  });

  it('keeps an unsettled hold and replaces a settled one', () => {
    const r = make({ remote: false });
    const dir = join(r.root, 'session');
    const base = { ticket: 'T-001', unit: 'usd' as const, estimated: true, state: 'held' as const };
    record(dir, { ...base, key: 'a', amount: 2 });
    record(dir, { ...base, key: 'b', amount: 2 });
    record(dir, { ...base, key: 'a', amount: 0.5, state: 'spent', estimated: false });
    expect(entries(dir).map(({ amount }) => amount)).toEqual([0.5, 2]);
  });
});

describe.concurrent('afterRelease checks', () => {
  const slow = "import { existsSync } from 'node:fs';\nif (existsSync('slow-bad.txt')) process.exit(1);\n";
  const config = { afterRelease: [{ name: 'browser', run: ['node', 'slow.mjs'] }] };
  const bugs = (r: Repo) => readdirSync(join(r.dir, 'docs/tickets')).filter((file) => file.includes('fails-on-main'));

  it('files one ticket for a new failure after a release', async () => {
    const r = make({ config, files: { 'slow.mjs': slow } });
    const id = r.ticket(1);
    r.plan({ [id]: step('slow-bad.txt') });
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('browser failed');
    expect(bugs(r)).toHaveLength(1);
    expect(r.read(`docs/tickets/${bugs(r)[0]!}`)).toContain('Check \\"browser\\" fails on main after 1.0.1');

    const again = await r.cli(['verify-main']);
    expect(again.status, again.out).toBe(1);
    expect(again.out).toContain('is already open for browser; not filed again');
    expect(bugs(r)).toHaveLength(1);
    expect(r.git('worktree', 'list')).not.toContain('verify-main');
  });

  it('leaves them to `factory release` when runs release nothing', async () => {
    const r = make({ config: { ...config, release: { when: 'after-merge' } }, files: { 'slow.mjs': slow } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'slow-bad.txt': 'x' } }] });
    const run = await r.cli(['run', id]);
    expect(run.status, run.out).toBe(0);
    expect(run.out).not.toContain('browser');
  });

  it('passes quietly, and does nothing when there are none', async () => {
    const passing = make({ config, files: { 'slow.mjs': slow } });
    const run = await passing.cli(['verify-main']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('browser passed.');
    expect((await make().cli(['verify-main'])).out).toContain('nothing to check');
  });
});
