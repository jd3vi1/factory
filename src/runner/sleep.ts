/**
 * Sleep. An idle computer that sleeps stalls a run for hours, so `factory run` holds a wake lock; where it sleeps
 * anyway (a closed lid), the time slept is measured and kept out of the run's durations.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { findExecutable } from '../init/system.ts';

export type WakeLock = { release(): void };

type AwakeOptions = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  pid?: number;
  start?: (command: string, args: string[]) => ChildProcess;
};

/** The command that keeps this computer awake until process `pid` ends; undefined where there is none. */
export function wakeCommand(platform: NodeJS.Platform, pid: number): string[] | undefined {
  if (platform === 'darwin') return ['caffeinate', '-i', '-w', String(pid)];
  if (platform !== 'linux') return undefined;
  // systemd-inhibit holds the lock while its command runs: one that ends soon after the runner does.
  return ['systemd-inhibit', '--what=sleep:idle', '--who=factory', '--why=Running tickets', '--mode=block',
    'sh', '-c', 'while kill -0 "$1" 2>/dev/null; do sleep 5; done', 'sh', String(pid)];
}

/** Undefined when nothing can hold the computer awake. The lock ends with this process however it ends. */
export function keepAwake({
  platform = process.platform, env = process.env, pid = process.pid,
  start = (command, args) => spawn(command, args, { stdio: 'ignore', env }),
}: AwakeOptions = {}): WakeLock | undefined {
  const [command, ...args] = wakeCommand(platform, pid) ?? [];
  const found = command && findExecutable(command, process.cwd(), env);
  if (!found) return undefined;
  const child = start(found, args);
  child.on('error', () => {});
  child.unref();
  return { release: () => { child.kill(); } };
}

export type SleepMeter = {
  /** Milliseconds slept since the meter started. */
  read(): number;
  stop(): void;
};

export type MeterOptions = {
  intervalMs?: number;
  /** A tick this much later than scheduled means the computer slept. */
  gapMs?: number;
  /** Added to the clock, so a test can make it jump. */
  skew?: Int32Array;
};

// A worker ticks on while the main thread is blocked running a gate step.
const TICKER = `
const { workerData: { shared, skew, intervalMs, gapMs } } = require('node:worker_threads');
const state = new BigInt64Array(shared);
const now = () => Date.now() + (skew ? Atomics.load(skew, 0) : 0);
setInterval(() => {
  const at = now();
  const late = at - Number(Atomics.load(state, 1)) - intervalMs;
  if (late > gapMs) Atomics.add(state, 0, BigInt(late));
  Atomics.store(state, 1, BigInt(at));
}, intervalMs);
`;

export function startSleepMeter({ intervalMs = 1000, gapMs = 15_000, skew }: MeterOptions = {}): SleepMeter {
  const shared = new SharedArrayBuffer(16);
  const state = new BigInt64Array(shared);
  const now = () => Date.now() + (skew ? Atomics.load(skew, 0) : 0);
  state[1] = BigInt(now());
  const worker = new Worker(TICKER, { eval: true, execArgv: [], workerData: { shared, skew, intervalMs, gapMs } });
  worker.on('error', () => {});
  worker.unref();
  return {
    read() {
      // A sleep that ended just before this call may not have been ticked yet.
      const late = now() - Number(Atomics.load(state, 1)) - intervalMs;
      return Number(Atomics.load(state, 0)) + (late > gapMs ? late : 0);
    },
    stop: () => { void worker.terminate(); },
  };
}
