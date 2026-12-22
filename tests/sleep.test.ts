/** Sleep: the wake lock, and keeping time slept out of a run's limits and durations. No test sleeps the machine. */
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { runGate } from '../src/gate/run.ts';
import { watchProcess } from '../src/providers/watch.ts';
import { keepAwake, startSleepMeter, wakeCommand } from '../src/runner/sleep.ts';
import { tempRepo } from './helpers/repo.ts';

const HOUR = 3_600_000;
const dirs: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function hang() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  return child;
}

/** A wall clock that can be moved forward, as waking from sleep moves it. */
function movable() {
  let offset = 0;
  return { now: () => Date.now() + offset, jump: (ms: number) => { offset += ms; } };
}

describe('a run that slept', () => {
  it('counts the time slept towards neither limit and gets a fresh idle window', async () => {
    const clock = movable();
    const started = Date.now();
    const watching = watchProcess(hang(), { idleMs: 600, maxMs: 30_000, now: clock.now, sleepGapMs: 1000 });
    await delay(300);
    clock.jump(HOUR);
    const result = await watching;
    expect(result.reason).toBe('idle');
    // Not stopped on waking: a whole idle window passed again.
    expect(Date.now() - started).toBeGreaterThanOrEqual(880);
    expect(result.sleptMs).toBeGreaterThan(HOUR - 1000);
    expect(result.sleptMs).toBeLessThan(HOUR + 1000);
  });

  it('moves the maximum forward by the time slept', async () => {
    const clock = movable();
    const started = Date.now();
    const watching = watchProcess(hang(), { maxMs: 700, now: clock.now, sleepGapMs: 1000 });
    await delay(300);
    clock.jump(HOUR);
    expect((await watching).reason).toBe('max');
    expect(Date.now() - started).toBeGreaterThanOrEqual(650);
  });

  it('records no sleep on a steady clock', async () => {
    expect((await watchProcess(hang(), { maxMs: 200 })).sleptMs).toBe(0);
  });

  it('is measured while the main thread is blocked in a step', async () => {
    const skew = new Int32Array(new SharedArrayBuffer(4));
    const meter = startSleepMeter({ intervalMs: 10, gapMs: 1000, skew });
    await delay(150);
    expect(meter.read()).toBe(0);
    Atomics.add(skew, 0, 60_000);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    expect(meter.read()).toBeGreaterThan(59_000);
    expect(meter.read()).toBeLessThan(61_000);
    meter.stop();
  });

  it('is kept out of the gate\'s seconds, step by step', () => {
    const repo = tempRepo({ remote: false });
    try {
      const ctx = repo.context();
      let reads = 0;
      // Each reading finds ten more seconds asleep.
      const meter = () => ({ read: () => reads++ * 10_000, stop: () => {} });
      const result = runGate(ctx, join(repo.root, 'check.log'), ctx.config.gate, 'gate', meter);
      expect(result).toMatchObject({ ok: true, seconds: 0, steps: [{ name: 'check', seconds: 0 }] });
      expect(result.sleptSeconds).toBeGreaterThan(0);
    } finally {
      repo.done();
    }
  });
});

describe('the wake lock', () => {
  const fake = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'wake-'));
    dirs.push(dir);
    writeFileSync(join(dir, name), '#!/bin/sh\n');
    chmodSync(join(dir, name), 0o755);
    return dir;
  };

  it('uses caffeinate on macOS and systemd-inhibit on Linux, tied to the runner', () => {
    expect(wakeCommand('darwin', 42)).toEqual(['caffeinate', '-i', '-w', '42']);
    expect(wakeCommand('linux', 42)).toEqual(expect.arrayContaining(['systemd-inhibit', '--what=sleep:idle', '42']));
    expect(wakeCommand('win32', 42)).toBeUndefined();
  });

  it('starts the command found on PATH and stops it on release', () => {
    const dir = fake('caffeinate');
    const calls: string[][] = [];
    let killed = false;
    const lock = keepAwake({
      platform: 'darwin', env: { PATH: dir }, pid: 7,
      start: (command, args) => {
        calls.push([command, ...args]);
        return { on: () => {}, unref: () => {}, kill: () => { killed = true; } } as unknown as ChildProcess;
      },
    });
    expect(calls).toEqual([[join(dir, 'caffeinate'), '-i', '-w', '7']]);
    lock!.release();
    expect(killed).toBe(true);
  });

  it('does nothing where there is no such command', () => {
    const start = () => { throw new Error('should not start'); };
    expect(keepAwake({ platform: 'darwin', env: { PATH: fake('other') }, start })).toBeUndefined();
    expect(keepAwake({ platform: 'win32', env: { PATH: '' }, start })).toBeUndefined();
  });
});
