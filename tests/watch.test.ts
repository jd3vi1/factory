import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { descendants, hasActiveChild, parseCpuTime, parsePs, watchProcess } from '../src/providers/watch.ts';

let dir: string;
const children: ChildProcess[] = [];
// Most tests only wait on timers, so they run side by side and are cleaned up together.
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'watch-')); });
afterAll(() => {
  for (const child of children.splice(0)) {
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ }
  }
  rmSync(dir, { recursive: true, force: true });
});

function node(script: string, detached = true) {
  const child = spawn(process.execPath, ['-e', script], { detached, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  return child;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const firstLine = (child: ChildProcess) => new Promise<string>((resolve) => createInterface({ input: child.stdout! }).once('line', resolve));

const HANG = 'setInterval(() => {}, 1000);';
const IGNORE_TERM = "process.on('SIGTERM', () => {});";
/** Starts a grandchild that ignores SIGTERM, prints its pid once it is ready, then hangs. */
const PARENT_OF_STUBBORN = (grandchildOptions = "{ stdio: ['ignore', 'pipe', 'inherit'] }") => `
  const { spawn } = require('node:child_process');
  const grandchild = spawn(process.execPath, ['-e', ${JSON.stringify(`${IGNORE_TERM} console.log('ready'); ${HANG}`)}], ${grandchildOptions});
  grandchild.stdout.once('data', () => console.log(grandchild.pid));
  ${HANG}`;

describe('watchProcess', () => {
  it('reports a normal exit with its code', async () => {
    const result = await watchProcess(node("console.log('hi'); process.exitCode = 3;"), { idleMs: 5000, maxMs: 10_000 });
    expect(result).toMatchObject({ reason: 'exit', code: 3, signal: null });
  });

  it('stops a silent process as idle', async () => {
    const child = node(HANG);
    const result = await watchProcess(child, { idleMs: 200 });
    expect(result).toMatchObject({ reason: 'idle', signal: 'SIGTERM' });
    expect(alive(child.pid!)).toBe(false);
  });

  it.concurrent('counts output on either stream as life, until the maximum', async () => {
    const child = node("let n = 0; setInterval(() => (n++ % 2 ? process.stdout : process.stderr).write('.'), 50);");
    const result = await watchProcess(child, { idleMs: 600, maxMs: 1500 });
    expect(result.reason).toBe('max');
    expect(result.lastOutputAt).toBeGreaterThan(Date.now() - 1000);
  });

  it.concurrent('waits while busy, then stops when the work ends', async () => {
    let asked = 0;
    const started = Date.now();
    const result = await watchProcess(node(HANG), { idleMs: 100, isBusy: async () => ++asked < 4 });
    expect(result.reason).toBe('idle');
    expect(asked).toBe(4);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
  });

  it.concurrent('does not let a busy or failing check outlast the limits', async () => {
    expect((await watchProcess(node(HANG), { idleMs: 100, maxMs: 500, isBusy: () => true })).reason).toBe('max');
    expect((await watchProcess(node(HANG), { idleMs: 100, isBusy: () => { throw new Error('no ps'); } })).reason).toBe('idle');
  });

  it.concurrent('kills a grandchild that ignores SIGTERM', async () => {
    const child = node(PARENT_OF_STUBBORN());
    const line = firstLine(child);
    const watching = watchProcess(child, { idleMs: 500, killGraceMs: 300 });
    const grandchild = Number(await line);
    expect(alive(grandchild)).toBe(true);
    expect((await watching).reason).toBe('idle');
    expect(alive(grandchild)).toBe(false);
  });

  it.concurrent('sends SIGKILL to a process that ignores SIGTERM', async () => {
    const child = node(`${IGNORE_TERM} console.log('ready'); ${HANG}`);
    const result = await watchProcess(child, { idleMs: 400, killGraceMs: 200 });
    expect(result).toMatchObject({ reason: 'idle', signal: 'SIGKILL' });
  });

  it.concurrent('stops what is left holding the output after a normal exit', async () => {
    const child = node(`
      const { spawn } = require('node:child_process');
      const left = spawn(process.execPath, ['-e', ${JSON.stringify(HANG)}], { stdio: ['ignore', 'inherit', 'inherit'] });
      console.log(left.pid);
      left.unref();`);
    const line = firstLine(child);
    const result = await watchProcess(child, { idleMs: 30_000 });
    expect(result).toMatchObject({ reason: 'exit', code: 0 });
    expect(alive(Number(await line))).toBe(false);
  });

  it.concurrent('lets a reader finish when a process outside the group keeps the pipe', async () => {
    const pidFile = join(dir, 'pid');
    const child = node(`
      const { spawn } = require('node:child_process');
      const escaped = spawn(process.execPath, ['-e', ${JSON.stringify(HANG)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(escaped.pid));
      console.log('started');
      escaped.unref();`);
    const lines: string[] = [];
    const reading = (async () => { for await (const line of createInterface({ input: child.stdout! })) lines.push(line); })();
    const result = await watchProcess(child, { idleMs: 30_000, killGraceMs: 100 });
    await reading;
    process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL');
    expect(result.reason).toBe('exit');
    expect(lines).toEqual(['started']);
  });

  it.concurrent('sends heartbeats', async () => {
    const beats: number[] = [];
    await watchProcess(node('setTimeout(() => {}, 500);'), { heartbeatMs: 100, onHeartbeat: ({ lastOutputAt }) => beats.push(lastOutputAt) });
    expect(beats.length).toBeGreaterThanOrEqual(2);
  });

  it('reports a command that never started', async () => {
    const child = spawn(join(dir, 'missing'), [], { detached: true });
    const result = await watchProcess(child, { idleMs: 100 });
    expect(result.reason).toBe('exit');
    expect((result.error as NodeJS.ErrnoException).code).toBe('ENOENT');
  });

  it.concurrent('handles a child that ended before it was watched, and one that is not a group leader', async () => {
    const done = node('');
    await new Promise((resolve) => done.once('close', resolve));
    expect((await watchProcess(done)).code).toBe(0);
    expect((await watchProcess(node(HANG, false), { idleMs: 100 })).reason).toBe('idle');
  });

  it('passes an interrupt on to the detached group, then ends as it would have', async () => {
    const watcher = new URL('../src/providers/watch.ts', import.meta.url).href;
    const script = `
      import { spawn } from 'node:child_process';
      import { watchProcess } from ${JSON.stringify(watcher)};
      const child = spawn(process.execPath, ['-e', ${JSON.stringify(HANG)}], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      watchProcess(child);
      console.log(child.pid);`;
    const flags = process.features.typescript ? [] : ['--experimental-strip-types'];
    const runner = spawn(process.execPath, [...flags, '--input-type=module', '-e', script], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(runner);
    const agent = Number(await firstLine(runner));
    const ended = new Promise((resolve) => runner.once('exit', (_, signal) => resolve(signal)));
    runner.kill('SIGINT');
    expect(await ended).toBe('SIGINT');
    await expect.poll(() => alive(agent)).toBe(false);
  });

  it('removes its signal handlers', async () => {
    const before = ['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'].map((name) => process.listenerCount(name));
    await watchProcess(node(''));
    expect(['SIGINT', 'SIGTERM', 'SIGHUP', 'exit'].map((name) => process.listenerCount(name))).toEqual(before);
  });
});

describe('hasActiveChild', () => {
  const parent = (work: string) => node(`
    const { spawn } = require('node:child_process');
    const worker = spawn(process.execPath, ['-e', ${JSON.stringify("process.stdout.write('ready');")} + ${JSON.stringify(work)}], { stdio: ['ignore', 'pipe', 'inherit'] });
    worker.stdout.once('data', () => console.log('ready'));
    ${HANG}`);

  it('sees a descendant using CPU', async () => {
    const child = parent('for (;;) {}');
    await firstLine(child);
    expect(await hasActiveChild(child.pid!, { sampleMs: 500 })).toBe(true);
  });

  it.concurrent('does not count a sleeping descendant, or none', async () => {
    const child = parent(HANG);
    await firstLine(child);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await hasActiveChild(child.pid!, { sampleMs: 500 })).toBe(false);
    const lone = node(`console.log('ready'); ${HANG}`);
    await firstLine(lone);
    expect(await hasActiveChild(lone.pid!, { sampleMs: 100 })).toBe(false);
  });

  it('keeps a quiet but working CLI from being called hung', async () => {
    const child = parent('const end = Date.now() + 4000; while (Date.now() < end) {} setInterval(() => {}, 1000);');
    await firstLine(child);
    const started = Date.now();
    // The sample length runs use: in a shorter one, a working process may get no CPU on a crowded machine.
    const result = await watchProcess(child, { idleMs: 500, isBusy: () => hasActiveChild(child.pid!) });
    expect(result.reason).toBe('idle');
    expect(Date.now() - started).toBeGreaterThan(2000);
  });

  it('reads both ps time formats and finds orphans in the group', () => {
    expect(parseCpuTime('0:01.25')).toBe(1250);
    expect(parseCpuTime('125:00.00')).toBe(7_500_000);
    expect(parseCpuTime('1-02:03:04')).toBe(93_784_000);
    const rows = parsePs('  10     1    10   0:00.00\n  11    10    10   0:00.10\n  12     1    10   0:00.20\n  13    11    13   0:00.00\n  14     1    14   0:09.00\n');
    expect(descendants(rows, 10).map(({ pid }) => pid)).toEqual([11, 12, 13]);
  });
});
