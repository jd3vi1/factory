/** The attempt record: written at launch, and settled on every way out of a run. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claude } from '../src/providers/claude.ts';
import { stopReasonFor } from '../src/runner/record.ts';
import { attemptSchema, formatStops } from '../src/usage/usage.ts';
import { CLI, tempRepo, type Repo } from './helpers/repo.ts';

type Attempt = Record<string, unknown> & { outcome: string };

const repos: Repo[] = [];
const make = () => {
  const repo = tempRepo({ remote: false });
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const records = (repo: Repo, id: string) => repo.readTicket(id).agentUsage as unknown as Attempt[];
const SPENT = { input: 2_000_000, cachedInput: 0, output: 1_000_000 };

/** Start a run whose agent reports its tokens and then hangs, and wait until it has. */
async function startHanging(repo: Repo, id: string) {
  const pidFile = join(repo.root, 'agent.pid');
  repo.plan({ [id]: [{ usage: SPENT, writePid: pidFile, hang: true }, { write: { 'done.txt': 'x' } }] });
  const runner = spawn(process.execPath, [CLI, 'run', id], { cwd: repo.dir, env: repo.env, stdio: 'ignore' });
  const ended = new Promise((resolve) => runner.once('exit', (code, signal) => resolve(signal ?? code)));
  const trace = `.cache/ticket-runs/${id}/attempt-1.jsonl`;
  await expect.poll(() => repo.exists(trace) && repo.read(trace).includes('usage'), { timeout: 20_000 }).toBe(true);
  return { runner, ended, agent: () => Number(repo.read('agent.pid', repo.root)) };
}

describe.concurrent('attempt records', () => {
  it('records a passing run with what it can tell about it', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ usage: SPENT, write: { 'feature.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    const [record, ...more] = records(r, id);
    expect(more).toEqual([]);
    expect(record).toMatchObject({
      outcome: 'Check passed', stopReason: 'passed', criteria: 1, tokens: SPENT, cost: { amount: 3, source: 'estimated' },
      gateSteps: [{ name: 'check' }], load: expect.any(Number),
    });
    expect(record).not.toHaveProperty('pid');
    expect(record).not.toHaveProperty('partial');
    expect(r.git('show', 'main:docs/tickets/T-001-sample.json')).not.toContain('Running');
  });

  it('has the record on the ticket while the agent works, and settles it on Ctrl-C', async () => {
    const r = make();
    const id = r.ticket(1);
    const { runner, ended } = await startHanging(r, id);
    expect(records(r, id)).toMatchObject([{ outcome: 'Running', pid: runner.pid, tokens: null }]);
    runner.kill('SIGINT');
    expect(await ended).toBe('SIGINT');
    expect(records(r, id)).toMatchObject([{ outcome: 'Interrupted', stopReason: 'interrupted', partial: true, tokens: SPENT, cost: { amount: 3 } }]);
  });

  it('records a run whose runner was killed, at the next start', async () => {
    const r = make();
    const id = r.ticket(1);
    const { runner, ended, agent } = await startHanging(r, id);
    runner.kill('SIGKILL');
    await ended;
    process.kill(-agent(), 'SIGKILL');
    expect(records(r, id)).toMatchObject([{ outcome: 'Running' }]);
    const again = await r.cli(['run', '--once']);
    expect(again.status, again.out).toBe(0);
    expect(again.out).toContain('recorded it as interrupted');
    expect(records(r, id)).toMatchObject([
      { outcome: 'Interrupted', stopReason: 'interrupted', partial: true, tokens: SPENT },
      { outcome: 'Check passed' },
    ]);
  });

  it('names why each attempt ended', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ status: 'blocked' }] });
    await r.cli(['run', '--once']);
    expect(records(r, id)).toMatchObject([{ outcome: 'Blocked', stopReason: 'blocked' }]);
    expect(stopReasonFor('Blocked', { needsHuman: true })).toBe('needs-human');
    expect(stopReasonFor('CLI failed', { limit: true })).toBe('usage-limit');
    expect(stopReasonFor('Missing result')).toBe('cli-error');
  });
});

describe('usage views', () => {
  it('show why runs stopped and the time slept, and treat old records as unknown', () => {
    const old = { startedAt: '2026-01-01T00:00:00.000Z', provider: 'claude', agent: 'Claude Code', model: 'm', effort: 'medium', outcome: 'Check failed', seconds: 1, promptBytes: 1, tokens: null, cost: null };
    expect(attemptSchema.parse(old)).toEqual(old);
    expect(formatStops([old])).toBe('');
    expect(formatStops([old, { ...old, stopReason: 'gate', sleptSeconds: 3700 }, { ...old, stopReason: 'passed' }])).toBe('gate 1 · 1 not recorded · slept 1h 1m');
  });
});

describe('a stopped Claude Code run', () => {
  const line = (event: object) => JSON.stringify(event);
  const request = (id: string, usage: object, model = 'claude-sonnet-5-5') => line({ type: 'assistant', message: { id, model, usage, content: [{ type: 'tool_use', name: 'Bash' }] } });
  const trace = [
    line({ type: 'system', subtype: 'init', claude_code_version: '9.9.9' }),
    request('a', { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_1h_input_tokens: 400_000 } }),
    request('a', { input_tokens: 1000, output_tokens: 100_000, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_1h_input_tokens: 400_000 } }),
    request('b', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 2_000_000 }),
    'not json',
  ].join('\n');

  it('is priced from the tokens in its stream, counting each request once', () => {
    const spent = claude.fromTrace!(trace, { id: 'claude-sonnet-5-5' });
    expect(spent).toMatchObject({ partial: true, cliVersion: '9.9.9', modelCalls: 2, tokens: { input: 3_001_000, cachedInput: 2_000_000, cacheWrite: 1_000_000, output: 100_000 } });
    // 1000 fresh + 600k 5-minute and 400k 1-hour writes + 2M reads + 100k out, at Sonnet's rates.
    expect(spent.cost).toMatchObject({ source: 'estimated', unit: 'usd' });
    expect(spent.cost!.amount).toBeCloseTo(0.002 + 1.5 + 1.6 + 0.2 + 1, 6);
  });

  it('has no cost for a model without a price', () => {
    const spent = claude.fromTrace!(request('a', { input_tokens: 5, output_tokens: 1 }, 'claude-new-9'), { id: 'claude-new-9' });
    expect(spent.tokens).toMatchObject({ input: 5 });
    expect(spent.cost).toBeUndefined();
  });
});
