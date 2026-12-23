import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { leanFlags, parseClaudeLimits, readClaudeResult } from '../src/providers/claude.ts';
import { parseCodexLimits, readCodexTokens } from '../src/providers/codex.ts';
import { agentFor, createProviders, getProvider, resolveModel } from '../src/providers/index.ts';
import { resolveCommand, runJsonLines } from '../src/providers/process.ts';
import { ClaudeStats } from '../src/providers/stats.ts';
import { estimateCost } from '../src/providers/types.ts';
import { attemptSchema, formatLimits, formatStats, summarizeStats } from '../src/usage/usage.ts';

const providers = createProviders({});
const dir = mkdtempSync(join(tmpdir(), 'factory-providers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('choosing an agent', () => {
  const settings = { providers, defaultAgent: 'codex' };
  const recommended = { agent: 'claude', model: 'opus', effort: 'high', why: 'x' };
  const pick = (...args: [typeof recommended | undefined, Parameters<typeof agentFor>[2], string?]) => {
    const { provider, model, effort, source } = agentFor(settings, ...args);
    return [provider.id, model.id, effort, source];
  };

  it('runs the recommendation unless another agent, model or effort is given', () => {
    expect(pick(recommended, {})).toEqual(['claude', 'claude-opus-5-6', 'high', 'ticket recommendation']);
    expect(pick(recommended, { effort: 'max' })).toEqual(['claude', 'claude-opus-5-6', 'max', 'ticket recommendation, overridden']);
    expect(pick(recommended, { provider: 'codex' })).toEqual(['codex', 'gpt-6.2-sol', 'medium', 'chosen agent']);
    expect(pick(recommended, {}, 'codex')).toEqual(['codex', 'gpt-6.2-sol', 'medium', 'chosen agent']);
    expect(pick(undefined, {})).toEqual(['codex', 'gpt-6.2-sol', 'medium', 'default agent']);
  });

  it('rejects another agent’s alias before launch but passes unknown ids through', () => {
    expect(() => resolveModel(providers, getProvider(providers, 'codex'), 'opus')).toThrow(/claude model/);
    expect(resolveModel(providers, getProvider(providers, 'codex'), 'gpt-9-new').id).toBe('gpt-9-new');
  });

  it('offers the stub only when FACTORY_STUB names a script', () => {
    expect(Object.keys(providers)).toEqual(['codex', 'claude', 'agy', 'opencode']);
    expect(Object.keys(createProviders({ FACTORY_STUB: 'x.mjs' }))).toContain('stub');
  });
});

describe('agent output', () => {
  it('reads Claude results and limit windows, and launches it lean', () => {
    expect(readClaudeResult({
      type: 'result', is_error: false, total_cost_usd: 0.0085, structured_output: { status: 'ready', handoff: 'done' },
      usage: { input_tokens: 2, cache_read_input_tokens: 40, cache_creation_input_tokens: 100, output_tokens: 76 },
    })).toMatchObject({ result: { status: 'ready' }, tokens: { input: 142, cachedInput: 40, cacheWrite: 100, output: 76 }, cost: { amount: 0.0085, unit: 'usd' } });
    expect(readClaudeResult({ type: 'result', is_error: true, subtype: 'error_max_turns', result: '{"status":"blocked","handoff":"x"}' }))
      .toMatchObject({ result: { status: 'blocked' }, failure: 'error_max_turns' });
    expect(parseClaudeLimits({ rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.125, resetsAt: 1 } } } })?.windows)
      .toEqual([{ name: '5h', minutes: 300, usedPercent: 12.5, resetsAt: 1 }]);
    expect(leanFlags(['Bash', 'Read'])).toEqual(expect.arrayContaining(['--tools', 'Bash,Read', '--disable-slash-commands', '--strict-mcp-config']));
    expect(leanFlags([])).toEqual([]);
  });

  it('reads Codex tokens and only its own rate-limit bucket', () => {
    expect(readCodexTokens({ input_tokens: 10, cached_input_tokens: 4, output_tokens: 3, reasoning_output_tokens: 1 })).toEqual({ input: 10, cachedInput: 4, output: 3, reasoning: 1 });
    expect(readCodexTokens({ input_tokens: 1, cached_input_tokens: 4, output_tokens: 3, reasoning_output_tokens: 1 })).toBeNull();
    const window = { usedPercent: 28, resetsAt: 1796389200, windowDurationMins: 10080 };
    expect(parseCodexLimits({ rateLimits: { primary: window } })?.windows[0]?.name).toBe('weekly');
    expect(parseCodexLimits({ rateLimits: { limitId: 'other', primary: window } })).toBeUndefined();
  });

  it.each([
    { status: 'SUCCESS', exitCode: 0, output: { structured_output: { status: 'ready', handoff: 'done' } } },
    { status: 'ERROR', exitCode: 1, output: { error: 'authentication required' } },
  ])('runs the Antigravity CLI and handles $status', async ({ status, exitCode, output }) => {
    const cwd = mkdtempSync(join(dir, 'agy-'));
    const executable = join(cwd, 'agy');
    const tracePath = join(cwd, 'trace.jsonl');
    const events = [{ event: 'result', result: { status, ...output, usage: { input_tokens: 70, cache_read_tokens: 25, output_tokens: 8 } } }];
    writeFileSync(executable, ['#!/bin/sh', 'printf "%s\\n" "$@" > args', ...events.map((event) => `printf '%s\\n' '${JSON.stringify(event)}'`), `exit ${exitCode}`].join('\n'), { mode: 0o755 });
    vi.stubEnv('AGY_BIN', executable);
    try {
      const provider = providers.agy!;
      const run = await provider.run({ cwd, prompt: 'Do it.', model: provider.models.helium!, effort: 'medium', schemaPath: 'schema.json', tracePath });
      expect(readFileSync(join(cwd, 'args'), 'utf8')).toContain('--json-schema\nschema.json\n');
      expect(run).toMatchObject({ launched: true, tokens: { input: 70, cachedInput: 25, output: 8 }, result: output.structured_output, failure: output.error });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('counts Claude calls once, with context, images and tools', () => {
    const usage = (context: number) => ({ input_tokens: 2, cache_read_input_tokens: context - 12, cache_creation_input_tokens: 10 });
    const call = (id: string, context: number, ...names: string[]) => ({ type: 'assistant', message: { id, usage: usage(context), content: names.map((name) => ({ type: 'tool_use', name })) } });
    const stats = new ClaudeStats();
    for (const event of [
      call('a', 10_000, 'Bash'), call('a', 10_000, 'Bash'),
      { type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'image' }] }] } },
      { ...call('c', 99_000, 'Bash'), parent_tool_use_id: 'sub' },
      call('d', 15_000, 'Read', 'StructuredOutput'),
    ]) stats.observe(event);
    expect(stats.result()).toEqual({ calls: 2, baselineContext: 10_000, peakContext: 15_000, images: 1, tools: { Bash: 2, Read: 1 } });
  });
});

describe('launching a CLI', () => {
  it('finds one outside the PATH and honours <NAME>_BIN', () => {
    const bin = join(dir, '.nvm', 'versions', 'node', 'v24.0.0', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'fakecli'), '#!/bin/sh\n');
    chmodSync(join(bin, 'fakecli'), 0o755);
    expect(resolveCommand('fakecli', { PATH: '/nonexistent' }, dir)).toBe(join(bin, 'fakecli'));
    expect(resolveCommand('nothere', { PATH: '/nonexistent' }, dir)).toBeUndefined();
    expect(resolveCommand('fakecli', { PATH: '', FAKECLI_BIN: join(bin, 'fakecli') }, dir)).toBe(join(bin, 'fakecli'));
    expect(resolveCommand('fakecli', { PATH: '', FAKECLI_BIN: '/no/such' }, dir)).toBeUndefined();
  });

  it('stops one that outlives its time limit', async () => {
    const run = await runJsonLines('node', ['-e', 'setTimeout(() => {}, 30000)'], dir, () => {}, { maxMs: 300 });
    expect(run.failure).toMatch(/timed out/);
  });
});

describe('usage records', () => {
  it('estimates cost from rates, pricing cache writes only when the rates do', () => {
    const tokens = { input: 3_000_000, cachedInput: 1_000_000, cacheWrite: 1_000_000, output: 1_000_000 };
    const rates = { unit: 'usd' as const, basis: 'Example', input: 1, cachedInput: 0.1, output: 5 };
    expect(estimateCost(tokens, rates)).toMatchObject({ amount: 7.1, source: 'estimated' });
    expect(estimateCost(tokens, { ...rates, cacheWrite: 2 })?.amount).toBeCloseTo(8.1);
    expect(estimateCost(null, rates)).toBeNull();
  });

  it('shows a limit change only within one reset window', () => {
    const window = (usedPercent: number, resetsAt: number) => ({ name: '5h', minutes: 300, usedPercent, resetsAt });
    const before = { capturedAt: '2026-12-04T09:00:00Z', windows: [window(3, 1796389200)] };
    const after = { capturedAt: '2026-12-04T10:00:00Z', windows: [window(9.25, 1796389260)] };
    expect(formatLimits({ before, after })).toBe('5h 3% → 9.25% (+6.25 pp)');
    expect(formatLimits({ after })).toBe('5h — → 9.25%');
  });

  it('summarizes recorded stats, leaving unmeasured runs out', () => {
    const base = { startedAt: '2026-12-11T10:00:00.000Z', provider: 'claude', agent: 'Claude Code', model: 'm', effort: 'medium', outcome: 'Check passed', seconds: 1, promptBytes: 1, tokens: null, cost: null };
    const measured = attemptSchema.parse({ ...base, stats: { calls: 40, baselineContext: 10_000, peakContext: 60_000, images: 2 } });
    expect(formatStats(summarizeStats([measured, attemptSchema.parse(base)]))).toBe('40 calls · context 10K at start, 60K at peak · 2 images');
    expect(formatStats(summarizeStats([attemptSchema.parse(base)]))).toBe('not recorded');
  });
});
