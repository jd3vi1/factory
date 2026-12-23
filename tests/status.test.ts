import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeStep, percentDone, progressOf, usualSeconds } from '../src/gate/progress.ts';
import { tempRepo } from './helpers/repo.ts';
import { clearStatus, isAlive, readStatus, readStatuses, renderStatus, statusData, writeStatus, type RunStatus } from '../src/runner-status/status.ts';

let runs: string;
beforeEach(() => { runs = mkdtempSync(join(tmpdir(), 'status-')); });
afterEach(() => { rmSync(runs, { recursive: true, force: true }); });

const status = (extra: Partial<RunStatus> = {}): RunStatus => ({
  ticket: 'T-1', provider: 'stub', model: 'small', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z',
  lastOutputAt: '2026-01-01T11:02:00.000Z', phase: 'gate', branch: 'stub/T-1', worktree: '/work/T-1', ...extra,
});
const now = Date.parse('2026-01-01T11:02:30.000Z');

describe('run status', () => {
  it('writes atomically and reads back', () => {
    const dir = join(runs, 'T-1');
    writeStatus(dir, status());
    writeStatus(dir, status({ phase: 'publish' }));
    expect(readStatus(dir)?.phase).toBe('publish');
    expect(readdirSync(dir)).toEqual(['status.json']);
    clearStatus(dir);
    expect(readStatus(dir)).toBeUndefined();
    clearStatus(dir);
  });

  it('lists runs newest first and skips what it cannot understand', () => {
    writeStatus(join(runs, 'T-1'), status());
    writeStatus(join(runs, 'T-2'), status({ ticket: 'T-2', startedAt: '2026-01-01T10:30:00.000Z' }));
    writeStatus(join(runs, 'T-3'), status());
    writeFileSync(join(runs, 'T-3', 'status.json'), '{"ticket":');
    writeFileSync(join(runs, 'notes.txt'), 'x');
    expect(readStatuses(runs).map(({ ticket }) => ticket)).toEqual(['T-2', 'T-1']);
    expect(readStatuses(join(runs, 'none'))).toEqual([]);
  });

  it('says what a running agent is doing', () => {
    expect(renderStatus([status({ phase: 'agent', activity: 'Running npm test' })], { now })).toContain('  now: Running npm test');
    expect(renderStatus([status({ phase: 'finished', activity: 'Running npm test' })], { now })).not.toContain('now:');
  });

  it('tells a live process from a dead one', () => {
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    expect(isAlive(process.pid)).toBe(true);
    expect(isAlive(dead)).toBe(false);
  });

  it('gives the data and the view', () => {
    const [data] = statusData([status()], { now, alive: () => false });
    expect(data).toMatchObject({ alive: false, elapsedSeconds: 3750, quietSeconds: 30, resume: 'cd /work/T-1 && factory run T-1' });
    const text = renderStatus([status()], { now, alive: () => true, runCommand: 'npm run tickets --' });
    expect(text).toContain('T-1  alive · gate · stub small');
    expect(text).toContain('elapsed 1h 2m · quiet for 30s · branch stub/T-1');
    expect(text).toContain('resume: cd /work/T-1 && npm run tickets -- T-1');
    expect(statusData([status({ worktree: "/my work/it's" })], { now })[0]!.resume).toBe("cd '/my work/it'\\''s' && factory run T-1");
    expect(renderStatus([])).toBe('No runs recorded.');
  });
});

describe('how far the checks are', () => {
  const at = { step: 'lint', index: 2, of: 4, startedAt: '2026-01-01T11:02:00.000Z' };

  it('names the step, and estimates a share only when every step has a history', () => {
    expect(percentDone(at, now)).toBeUndefined();
    expect(describeStep(at, now)).toBe('2 of 4: lint…');
    const usual = { step: 60, before: 20, all: 200 };
    expect(percentDone({ ...at, usual }, now)).toBe(25);
    expect(describeStep({ ...at, usual }, now)).toBe('2 of 4: lint… (usually 1m, about 25% done)');
    // A step that takes longer than usual does not run past its share.
    expect(percentDone({ ...at, usual }, now + 3_600_000)).toBe(39);
    expect(describeStep({ step: 'test', index: 1, of: 1, startedAt: at.startedAt }, now)).toBe('test…');
    expect(renderStatus([status({ gate: { ...at, usual } })], { now })).toContain('  now: 2 of 4: lint… (usually 1m, about 25% done)');
  });

  it('goes by the median of the last passing runs of the same step', () => {
    const repo = tempRepo({ remote: false, config: { gate: [{ name: 'lint', run: ['true'] }, { name: 'test', run: ['true'] }] } });
    try {
      const times = (day: number, lint: number, test: number, gateFailure?: string) => ({
        startedAt: `2026-01-0${day}T00:00:00.000Z`, provider: 'stub', agent: 'Stub', model: 'm', effort: 'low', outcome: 'x', seconds: 1, promptBytes: 1, tokens: null, cost: null,
        gateSteps: [{ name: 'lint', seconds: lint }, { name: 'test', seconds: test }], ...gateFailure && { gateFailure },
      });
      repo.ticket(1, { agentUsage: [times(1, 10, 30), times(2, 12, 40), times(3, 50, 1, 'broken')] });
      const ctx = repo.context();
      expect([...usualSeconds(ctx)]).toEqual([['lint', 12], ['test', 40]]);
      expect(progressOf(ctx, ctx.config.gate)(1)).toMatchObject({ step: 'test', index: 2, of: 2, usual: { step: 40, before: 12, all: 52 } });
      expect(progressOf(ctx, [{ name: 'lint', run: ['other'] }])(0).usual).toBeUndefined();
    } finally {
      repo.done();
    }
  });
});
