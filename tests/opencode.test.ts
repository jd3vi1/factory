import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runLive } from '../src/live/run.ts';
import { modelRef, opencode, throughOpencode } from '../src/providers/opencode.ts';
import { codex } from '../src/providers/codex.ts';
import { RESULT_SCHEMA, type RunRequest } from '../src/providers/types.ts';

vi.mock('../src/live/run.ts', () => ({ runLive: vi.fn() }));

const dir = mkdtempSync(join(tmpdir(), 'factory-opencode-'));
const schemaPath = join(dir, 'schema.json');
beforeAll(() => {
  writeFileSync(schemaPath, JSON.stringify(RESULT_SCHEMA));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

// The shapes OpenCode 2.6.7 prints.
const line = (type: string, more: object) => ({ type, timestamp: 1_800_000_000_000, sessionID: 'ses_T1', ...more });
const step = (cost = 0.5) => line('step_finish', { part: { cost, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 40, write: 10 } } } });
const says = (text: string) => line('text', { part: { text } });
const tool = (name: string, input: object, metadata: object = {}) => line('tool_use', {
  part: { id: `call_${name}`, tool: name, state: { status: 'completed', input, output: 'T output', time: { start: 1, end: 2 }, metadata: { metadata } } },
});
const ANSWER = '{"status":"ready","handoff":"T done","question":""}';
const answer = [says(`Here it is.\n\`\`\`json\n${ANSWER}\n\`\`\``), step()];

type Call = { events?: object[]; stderr?: string; exit?: number; hang?: boolean };
let made = 0;

/** A fake `opencode` that plays one scripted call after another, and keeps what it was given. */
function fake(calls: Call[]) {
  const home = mkdtempSync(join(dir, `run-${++made}-`));
  const bin = join(home, 'opencode');
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === '--version') { console.log('opencode v2.6.7'); process.exit(0); }
const file = ${JSON.stringify(join(home, 'seen.json'))};
const seen = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
seen.push({ args: process.argv.slice(2), config: process.env.OPENCODE_CONFIG_CONTENT });
fs.writeFileSync(file, JSON.stringify(seen));
const calls = ${JSON.stringify(calls)};
const call = calls[Math.min(seen.length, calls.length) - 1];
for (const event of call.events ?? []) console.log(JSON.stringify(event));
if (call.stderr) process.stderr.write(call.stderr);
if (call.hang) setTimeout(() => {}, 60000); else process.exitCode = call.exit ?? 0;
`);
  chmodSync(bin, 0o755);
  const request: RunRequest = {
    cwd: home, prompt: '- T do it', model: opencode.models.flash!, effort: 'default', schemaPath, tracePath: join(home, 'trace.jsonl'),
    env: { PATH: process.env.PATH, OPENCODE_BIN: bin, OPENCODE_CONFIG_CONTENT: '{"username":"T","permissions":[{"action":"shell","resource":"rm*","effect":"deny"}]}' },
  };
  return {
    request,
    seen: () => JSON.parse(readFileSync(join(home, 'seen.json'), 'utf8')) as { args: string[]; config: string }[],
    trace: () => readFileSync(request.tracePath!, 'utf8').trim().split('\n'),
  };
}

describe('OpenCode', () => {
  it('runs a ticket and reads the answer, the spend and the commands', async () => {
    const run = fake([{ events: [tool('shell', { command: 'npm test' }, { exit: 1 }), tool('edit', { path: 'a.js' }), step(), ...answer] }]);
    const output = await opencode.run(run.request);
    expect(output).toMatchObject({
      launched: true, result: { status: 'ready', handoff: 'T done' }, sessionId: 'ses_T1', cliVersion: '2.6.7',
      // Both kinds of cached input count as input, and reasoning as output.
      tokens: { input: 300, cachedInput: 80, cacheWrite: 20, output: 50, reasoning: 10 },
      cost: { amount: 1, unit: 'usd', basis: 'OpenCode' }, commands: 2, shellCommands: 1, stats: { calls: 2, peakContext: 150 },
    });
    expect(output.failure).toBeUndefined();
    const [{ args, config }] = run.seen() as [{ args: string[]; config: string }];
    expect(args.slice(0, 7)).toEqual(['run', '--standalone', '--auto', '--format', 'json', '--model', 'opencode/deepseek-v4.1-flash-free']);
    // A prompt that starts with a dash is still a prompt.
    expect(args.at(-2)).toBe('--');
    expect(args.at(-1)).toMatch(/^- T do it\n[\s\S]*"handoff"/);
    const settings = JSON.parse(config);
    expect(settings).toMatchObject({ username: 'T', update: 'disable', snapshots: false });
    expect(settings.permissions.map((rule: { action: string }) => rule.action)).toEqual(['shell', 'question']);
  });

  it('asks once more for a missing answer, in the same session, and then gives up', async () => {
    const run = fake([{ events: [says('All done.'), step()] }, { events: answer }]);
    const output = await opencode.run({ ...run.request, resume: 'ses_T1' });
    expect(output).toMatchObject({ result: { status: 'ready' }, tokens: { input: 300 }, cost: { amount: 1 } });
    const [first, second] = run.seen();
    for (const { args } of [first!, second!]) expect(args.join(' ')).toContain('--session ses_T1 --');
    expect(second!.args.at(-1)).toContain('Do no other work');
    expect(run.trace()).toHaveLength(4);

    const never = fake([{ events: [says('All done.'), step()] }]);
    expect((await opencode.run(never.request)).failure).toMatch(/no readable answer.*--model/);
    expect(never.seen()).toHaveLength(2);
  });

  it('reports a used-up quota with its reset, and a model that is gone', async () => {
    const quota = fake([{ exit: 1, events: [line('error', { error: { type: 'provider.quota', message: 'Out', retryAfterMs: 60_000 } })] }]);
    const output = await opencode.run(quota.request);
    expect(output.limit).toMatchObject({ resetsAt: 1_800_000_060 });
    expect(output.failure).toContain('Out');
    expect(quota.seen()).toHaveLength(1);

    const gone = fake([{ exit: 1, events: [line('error', { error: { type: 'provider.no-route', message: 'Model unavailable' } })] }]);
    expect((await opencode.run(gone.request)).failure).toMatch(/does not offer opencode\/deepseek-v4.1-flash-free.*--model/);
  });

  it('stops a run whose next retry is too far away', async () => {
    const at = Date.now() + 3_600_000;
    const retry = (type: string) => ({ events: [line('retry', { attempt: 2, nextRetryAt: at, error: { type, message: 'Slow down' } })], hang: true });
    const limited = await opencode.run(fake([retry('provider.free-limit')]).request);
    expect(limited.limit).toMatchObject({ resetsAt: Math.ceil(at / 1000) });
    const throttled = await opencode.run(fake([retry('provider.rate-limit')]).request);
    expect(throttled.limit).toBeUndefined();
    expect(throttled.failure).toMatch(/wait 60 min.*Slow down/);
  }, 20_000);

  it('tries a start that lost the race for the data folder once more', async () => {
    const run = fake([{ exit: 1, stderr: 'Standalone server exited before reporting readiness\n' }, { events: answer }]);
    expect(await opencode.run(run.request)).toMatchObject({ result: { status: 'ready' } });
    expect(run.seen()).toHaveLength(2);

    const broken = fake([{ exit: 1, stderr: 'T broke\n' }]);
    expect((await opencode.run(broken.request)).failure).toBe('OpenCode stopped (exit 1): T broke');
    expect(broken.seen()).toHaveLength(1);
  });

  it('runs another agent under its own name, leaving a plan\'s cost to the rates', async () => {
    const readLimits = vi.fn(async () => ({ capturedAt: '2026-01-01T00:00:00Z', windows: [] }));
    const routed = throughOpencode({ ...codex, readLimits });
    expect(routed).toMatchObject({ id: 'codex', route: 'opencode', name: 'Codex CLI through OpenCode', efforts: codex.efforts, models: codex.models });
    const run = fake([{ events: [says(ANSWER), step(0)] }]);
    const output = await routed.run({ ...run.request, model: codex.models.sol!, effort: 'high' });
    expect(run.seen()[0]!.args).toContain('openai/gpt-6.2-sol#high');
    expect(output.tokens?.input).toBe(150);
    expect(output.cost).toBeUndefined();
    expect(readLimits).toHaveBeenCalledTimes(2);
    expect(routed.fromTrace!(run.trace().join('\n'), codex.models.sol!)).toMatchObject({ tokens: { input: 150 } });
  });

  it('names models the way OpenCode does', () => {
    expect(modelRef('claude', 'claude-opus-5-6', 'max')).toBe('claude-agent/claude-opus-5-6#max');
    expect(modelRef('agy', 'gemini-helium', 'low')).toBe('google/gemini-helium#low');
    expect(modelRef('opencode', 'x/y/z#high', 'default')).toBe('x/y/z#high');
    expect(modelRef('opencode', 'x/y#high', 'low')).toBe('x/y#low');
  });

  it('runs a live request on the server, reading the same events', async () => {
    vi.mocked(runLive).mockImplementation(async (_request, _model, onEvent) => {
      for (const event of answer) onEvent(event);
      return { launched: true, sessionId: 'ses_T2' };
    });
    const run = fake([{}]);
    const live = { gitDir: dir, root: dir, ticket: 'T1', title: 'T title', questionMs: 1000 };
    const output = await opencode.run({ ...run.request, effort: 'high', live });
    expect(output).toMatchObject({ result: { status: 'ready' }, sessionId: 'ses_T2', tokens: { input: 150 } });
    const [request, model] = vi.mocked(runLive).mock.calls[0]!;
    expect(model).toEqual({ providerID: 'opencode', id: 'deepseek-v4.1-flash-free', variant: 'high' });
    // Someone can answer a live run, so the question tool stays.
    expect(request.env!.OPENCODE_CONFIG_CONTENT).not.toContain('"question"');
  });
});
