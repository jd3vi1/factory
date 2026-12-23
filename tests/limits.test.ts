/** Usage limits: holding back, stopping with what to do, waiting, and telling a limit from other errors. */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseAgyUsage, parseClaudeUsage, parseReset } from '../src/providers/account.ts';
import { claude } from '../src/providers/claude.ts';
import { codex } from '../src/providers/codex.ts';
import { OUT_OF_USAGE } from '../src/providers/types.ts';
import { endedOnLimit } from '../src/runner/limits.ts';
import type { LimitSnapshot } from '../src/usage/usage.ts';
import { latestSummary, renderSummary } from '../src/unattended/summary.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const dirs: string[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo({ remote: false, ...options });
  repos.push(repo);
  return repo;
};
afterAll(() => {
  for (const repo of repos.splice(0)) repo.done();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const window = (usedPercent: number, inSeconds: number) => JSON.stringify({
  capturedAt: new Date().toISOString(), windows: [{ name: '5h', minutes: 300, usedPercent, resetsAt: Math.ceil(Date.now() / 1000) + inSeconds }],
});
const outcomes = (repo: Repo, id: string) => (repo.readTicket(id).agentUsage ?? []) as unknown as { outcome: string; stopReason: string }[];

describe.concurrent('factory run and usage limits', () => {
  it('does not start on an account that is nearly out, and warns when one is filling', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'a.txt': 'a' } }] });
    const limits = join(r.root, 'limits.json');
    writeFileSync(limits, window(96, 3600));
    const held = await r.cli(['run', '--once'], { FACTORY_STUB_LIMITS: limits });
    expect(held.status).toBe(2);
    expect(held.out).toContain('the stub 5h limit is at 96%');
    expect(held.out).toContain(`factory run ${id} (add --wait`);
    expect(held.out).toContain('factory run --handoff codex');
    expect(r.readTicket(id).agentUsage).toBeUndefined();
    writeFileSync(limits, window(70, 3600));
    const ran = await r.cli(['run', '--once'], { FACTORY_STUB_LIMITS: limits });
    expect(ran.status, ran.out).toBe(0);
    expect(ran.out).toContain('Note: the stub 5h limit is at 70%');
  });

  it('stops on a limit with the reset time, then holds later runs until it', async () => {
    const r = make();
    const one = r.ticket(1);
    r.plan({ [one]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 3600 } }] });
    const run = await r.cli(['run', one]);
    expect(run.status).toBe(2);
    expect(run.out).toContain('Stub agent is out of usage (usage limit reached), resetting');
    expect(outcomes(r, one)).toMatchObject([{ outcome: 'Usage limit', stopReason: 'usage-limit' }]);
    const again = await r.cli(['run', one]);
    expect(again.out).toContain('the stub usage limit is at 100%');
    expect(outcomes(r, one)).toHaveLength(1);
    expect(r.read('half.txt')).toBe('h');
  });

  it('takes an agent that wraps up on its limit for a limit stop, not a blocker', async () => {
    const r = make();
    const [one, two] = [r.ticket(1), r.ticket(2)];
    r.plan({
      [one]: [{ write: { 'half.txt': 'h' }, status: 'blocked', handoff: 'Usage limit reached, so I stopped early. Next: the second half.' }, { write: { 'rest.txt': 'r' } }],
      [two]: [{ status: 'blocked', handoff: 'The page that shows the usage limit has no design.' }],
    });
    const run = await r.cli(['run', one]);
    expect(run.status, run.out).toBe(2);
    expect(outcomes(r, one)).toMatchObject([{ outcome: 'Usage limit', stopReason: 'usage-limit' }]);
    expect(r.readTicket(one).notes!.at(-1)!.text).toContain('Next: the second half.');
    // Runs again without being asked to.
    const again = await r.cli(['run', one]);
    expect(again.status, again.out).toBe(0);
    await r.cli(['run', two]);
    expect(outcomes(r, two)).toMatchObject([{ outcome: 'Blocked' }]);
  });

  it('compares what the agent said with the account when it can', () => {
    const r = make();
    const ctx = r.context();
    const ended = (handoff: string, usedPercent: number, seconds = 3600) => endedOnLimit(ctx, {
      result: { status: 'blocked', handoff }, limits: { after: JSON.parse(window(usedPercent, seconds)) as LimitSnapshot },
    });
    expect(ended('The usage limit is close, so I stop here.', 99)?.resetsAt).toBeGreaterThan(Date.now() / 1000);
    expect(ended('Usage limit reached.', 40)).toBeUndefined();
    expect(ended('The database is down.', 99)).toBeUndefined();
  });

  it('waits for the reset with --wait, keeping the work and the retries', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 1 } }, { write: { 'rest.txt': 'r' } }] });
    const run = await r.cli(['run', '--once', '--wait', '--retries', '0']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('waiting for the stub limit until');
    expect(r.git('show', 'main:half.txt')).toBe('h');
    expect(outcomes(r, id).map(({ stopReason }) => stopReason)).toEqual(['usage-limit', 'passed']);
  });

  it('goes on in a queue with tickets of other agents', async () => {
    const r = make();
    const one = r.ticket(1, { priority: 'P1', recommended: { agent: 'claude', model: 'sonnet', why: 'x' } });
    const two = r.ticket(2);
    r.plan({ [two]: [{ write: { 'two.txt': '2' } }] });
    r.write('.git/factory-limits-claude.json', window(100, 3600));
    const run = await r.cli(['run']);
    expect(run.status).toBe(2);
    expect(run.out).toContain(`Stopped at ${one}: the claude 5h limit is at 100%`);
    expect(run.out).toContain('claude is out of usage');
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.git('show', 'main:two.txt')).toBe('2');
    expect(r.readTicket(two).status).toBe('done');
  });
});

describe.concurrent('a usage limit with several tickets', () => {
  const claude = { recommended: { agent: 'claude', model: 'sonnet', why: 'x' } };

  it('leaves the agent\'s tickets and keeps their work for a retry, unattended', async () => {
    const r = make();
    const [one, two, three] = [r.ticket(1), r.ticket(2), r.ticket(3, claude)];
    r.plan({ [one]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 3600 } }, { write: { 'rest.txt': 'r' } }], [two]: [{ write: { 'two.txt': '2' } }] });
    r.write('.git/factory-limits-claude.json', window(100, 3600));
    const run = await r.cli(['run', '--unattended']);
    expect(run.status, run.out).toBe(2);
    expect(run.out).toContain(`${two} skipped: stub is out of usage until`);
    expect(run.out).not.toContain('could not be started');
    const summary = latestSummary(r.context());
    expect(summary.tickets.map(({ id, outcome }) => [id, outcome])).toEqual([[one, 'out-of-usage'], [two, 'out-of-usage'], [three, 'out-of-usage']]);
    expect(summary.tickets[1]!.where).toMatch(/^stub is out of usage until \d{4}-/);
    expect(renderSummary(summary)).toContain('3 left for a usage limit');
    // The work is parked on the ticket's branch and comes back when it is next run.
    expect(r.git('show', `stub/${one}:half.txt`)).toBe('h');
    rmSync(join(r.dir, '.git/factory-limits-stub.json'));
    const again = await r.cli(['run', one]);
    expect(r.git('show', 'main:half.txt'), again.out).toBe('h');
  });

  it('exits 2 from a parallel run that a limit left unfinished', async () => {
    const r = make();
    const [one, two] = [r.ticket(1, claude), r.ticket(2)];
    r.plan({ [two]: [{ write: { 'two.txt': '2' } }] });
    r.write('.git/factory-limits-claude.json', window(100, 3600));
    const run = await r.cli(['run', '--parallel', '2']);
    expect(run.status, run.out).toBe(2);
    expect(run.out).toContain(`${one}  stopped:`);
    expect(r.git('show', 'main:two.txt')).toBe('2');
  });

  /** The example board's script in Claude Code's place: nothing real is started. */
  const scripted = (r: Repo) => {
    const binary = join(r.root, 'claude');
    writeFileSync(binary, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, '../demo/board/agent.mjs')}' claude "$@"\n`);
    chmodSync(binary, 0o755);
    return { CLAUDE_BIN: binary };
  };
  const plain = { version: undefined, paths: { log: undefined, logArchive: undefined } };

  it('hands the ticket to the next agent of agents.limits.handoff, with its work', async () => {
    const r = make({ config: { ...plain, agents: { limits: { handoff: ['claude'] } } } });
    const one = r.ticket(1);
    r.plan({ [one]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 3600 } }] });
    const run = await r.cli(['run', one, '--parallel', '1'], scripted(r));
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain(`stub is out of usage; handing ${one} to claude.`);
    expect(r.git('show', 'main:half.txt')).toBe('h');
    const { agentUsage, notes } = JSON.parse(r.git('show', `main:docs/tickets/${one}-sample.json`)) as { agentUsage: { provider: string }[]; notes: { text: string }[] };
    expect(agentUsage.map(({ provider }) => provider)).toEqual(['stub', 'claude']);
    expect(notes.map(({ text }) => text).join()).toContain('Handed off from stub to claude');
  });

  it('stops as before without it, and is handed over by name in its own worktree', async () => {
    const r = make({ config: plain });
    const one = r.ticket(1);
    r.plan({ [one]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 3600 } }] });
    const env = scripted(r);
    const run = await r.cli(['run', one, '--parallel', '1'], env);
    expect(run.status, run.out).toBe(2);
    expect(run.out).toContain('is kept on stub/');
    const taken = await r.cli(['run', one, '--parallel', '1', '--handoff', 'claude/opus'], env);
    expect(taken.status, taken.out).toBe(0);
    expect(r.git('show', 'main:half.txt')).toBe('h');
    expect(r.git('branch', '--list', '*/T-001')).toBe('');
  });

  it('goes on in a worktree batch with another agent\'s ticket', async () => {
    const r = make();
    const [one, two, three] = [r.ticket(1, claude), r.ticket(2), r.ticket(3, claude)];
    r.plan({ [two]: [{ write: { 'two.txt': '2' } }] });
    r.write('.git/factory-limits-claude.json', window(100, 3600));
    const run = await r.cli(['run', '1,2,3', '--worktree']);
    expect(run.status, run.out).toBe(2);
    expect(run.out).toContain(`${three} skipped: claude is out of usage until`);
    expect(run.out).toContain(`Left for a usage limit: ${one}, ${three}`);
    expect(r.git('show', 'main:two.txt')).toBe('2');
  });
});

describe('telling a usage limit from other errors', () => {
  /** A stand-in CLI that prints these events and exits 1. */
  async function run(provider: typeof claude, name: string, events: object[]) {
    const cwd = mkdtempSync(join(tmpdir(), 'limit-'));
    dirs.push(cwd);
    const binary = join(cwd, name);
    writeFileSync(join(cwd, 'events'), events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    writeFileSync(binary, '#!/bin/sh\n[ "$1" = app-server ] && exit 0\n[ "$1" = --version ] && exit 0\ncat events\nexit 1\n');
    chmodSync(binary, 0o755);
    writeFileSync(join(cwd, 'schema.json'), '{}');
    const env = { PATH: '/bin:/usr/bin', [`${name.toUpperCase()}_BIN`]: binary };
    return provider.run({ cwd, prompt: 'x', model: { id: 'm' }, effort: 'low', schemaPath: join(cwd, 'schema.json'), env });
  }
  const result = (text: string) => ({ type: 'result', subtype: 'success', is_error: true, result: text });

  it('reads Claude Code\'s rejected rate limit event', async () => {
    const output = await run(claude, 'claude', [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1900000000 } }, result("You've hit your session limit · resets 3pm")]);
    expect(output.limit).toEqual({ resetsAt: 1900000000, message: "You've hit your session limit · resets 3pm" });
    expect(output.failure).toBe("You've hit your session limit · resets 3pm");
  });

  it('reads the limit from the error text, and leaves other errors alone', async () => {
    expect((await run(claude, 'claude', [result('Claude AI usage limit reached|1900000000')])).limit?.resetsAt).toBe(1900000000);
    const other = await run(claude, 'claude', [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } }, result('API Error: Server is temporarily limiting requests')]);
    expect(other.limit).toBeUndefined();
  });

  it('reads Codex\'s failed turn', async () => {
    const output = await run(codex, 'codex', [{ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again at 4:00 PM." } }]);
    expect(output.limit).toEqual({ resetsAt: null, message: "You've hit your usage limit. Try again at 4:00 PM." });
  });

  it('passes the Claude Code options on only when they are set', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'options-'));
    dirs.push(cwd);
    const binary = join(cwd, 'claude');
    writeFileSync(binary, '#!/bin/sh\nenv > env.txt\n');
    chmodSync(binary, 0o755);
    writeFileSync(join(cwd, 'schema.json'), '{}');
    const launch = async (claudeOptions?: { promptCacheTtl?: '5m'; autoCompactTokens?: number }) => {
      await claude.run({ cwd, prompt: 'x', model: { id: 'm' }, effort: 'low', schemaPath: join(cwd, 'schema.json'), env: { PATH: '/bin:/usr/bin', CLAUDE_BIN: binary }, claudeOptions });
      return readFileSync(join(cwd, 'env.txt'), 'utf8');
    };
    expect(await launch()).not.toMatch(/CACHE_TTL|AUTO_COMPACT/);
    const set = await launch({ promptCacheTtl: '5m', autoCompactTokens: 150_000 });
    expect(set).toContain('CLAUDE_CODE_PROMPT_CACHE_TTL=5m');
    expect(set).toContain('CLAUDE_CODE_AUTO_COMPACT_WINDOW=150000');
  });

  it.each(['Credit balance is too low', "You've hit your Opus limit", 'insufficient_quota'])('counts %s', (message) => {
    expect(OUT_OF_USAGE.test(message)).toBe(true);
  });
});

describe('the usage the CLIs report', () => {
  const now = Date.parse('2026-12-23T09:00:00Z');
  const iso = (seconds: number | null) => new Date(seconds! * 1000).toISOString();

  it('reads Claude Code\'s windows, one model\'s apart', () => {
    const text = `You are using your subscription

Current session: 53% used · 1h 43m of 5h · resets Dec 23 at 4:50pm (Asia/Kolkata)
Current week (all models): 20% used · resets Dec 27 at 12:30am (Asia/Kolkata)
Current week (Sonnet only): 4% used

Last 24h · 82% of something`;
    expect(parseClaudeUsage(text, now)?.windows).toEqual([
      { name: '5h', minutes: 300, usedPercent: 53, resetsAt: Date.parse('2026-12-23T11:20:00Z') / 1000 },
      { name: 'weekly', minutes: 10080, usedPercent: 20, resetsAt: Date.parse('2026-12-26T19:00:00Z') / 1000 },
      { name: 'weekly sonnet', minutes: 10080, usedPercent: 4, resetsAt: null },
    ]);
    expect(parseClaudeUsage('Unknown command: /usage', now)).toBeUndefined();
  });

  it('reads a reset without a date, over New Year and in an unknown zone', () => {
    expect(iso(parseReset('resets 9:30am (UTC)', now))).toBe('2026-12-23T09:30:00.000Z');
    expect(iso(parseReset('resets 8am (UTC)', now))).toBe('2026-12-24T08:00:00.000Z');
    expect(iso(parseReset('resets Jan 2 at 12am (America/New_York)', now))).toBe('2027-01-02T05:00:00.000Z');
    // As Claude Code writes it lately.
    expect(iso(parseReset(' · day 4 of 7 · resets Dec 26, 7pm (UTC)', now))).toBe('2026-12-26T19:00:00.000Z');
    expect(parseReset('resets 8am (Nowhere/Here)', now)).toBeNull();
  });

  it('reads Antigravity\'s groups', () => {
    const group = (name: string) => ({ name, buckets: [{ window: 'weekly', remaining_fraction: 0.898, reset_time: '2026-12-29T15:57:58Z' }] });
    const report = (...groups: object[]) => ({ command: { data: { groups } } });
    expect(parseAgyUsage(report(group('Gemini Models')), now)?.windows).toEqual([{ name: 'weekly', minutes: 10080, usedPercent: 10.2, resetsAt: Date.parse('2026-12-29T15:57:58Z') / 1000 }]);
    expect(parseAgyUsage(report(group('Gemini Models'), group('Other Models')), now)?.windows.map(({ name }) => name)).toEqual(['weekly gemini', 'weekly other']);
    expect(parseAgyUsage({ status: 'ERROR' }, now)).toBeUndefined();
  });
});
