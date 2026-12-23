/**
 * Hung-run detection for agent CLIs. Output counts as life. A CLI that goes quiet while something it
 * started is working (a build, a test suite) is not hung, which `isBusy` and `hasActiveChild` report.
 * macOS and Linux only: stopping uses process groups.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export type WatchReason = 'idle' | 'max' | 'exit' | 'stopped';

export type Heartbeat = { startedAt: number; lastOutputAt: number; sleptMs: number };

export type WatchOptions = {
  /** Stop after this long with no output and nothing busy. Needs stdout or stderr piped. */
  idleMs?: number;
  /** Stop after this long, whatever it is doing. */
  maxMs?: number;
  /** Asked when the output has been quiet for `idleMs`: true gives it another `idleMs`. */
  isBusy?: () => boolean | Promise<boolean>;
  onHeartbeat?: (beat: Heartbeat) => void;
  /** Default 30 seconds. */
  heartbeatMs?: number;
  /** Time between SIGTERM and SIGKILL. Default 30 seconds. */
  killGraceMs?: number;
  /** The wall clock. A test can make it jump, the way it does when a computer wakes. */
  now?: () => number;
  /** A timer this much later than scheduled means the computer slept. Default 15 seconds. */
  sleepGapMs?: number;
  /** The caller's own reason to stop it. */
  abort?: AbortSignal;
};

export type WatchResult = {
  reason: WatchReason;
  code: number | null;
  signal: NodeJS.Signals | null;
  lastOutputAt: number;
  /** Time the computer was asleep, which counts towards neither limit. */
  sleptMs: number;
  /** The process never started. */
  error?: Error;
};

/** How long output pipes may stay open after the CLI exits before what holds them is stopped. */
const DRAIN_MS = 2_000;
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Watch a child until it ends or is stopped. Spawn it with `detached: true` and piped output, and call
 * this at once. Stopping signals its whole process group, so what it started dies with it. Because a
 * detached child no longer receives the terminal's Ctrl-C, SIGINT, SIGTERM and SIGHUP are passed on.
 */
export function watchProcess(child: ChildProcess, options: WatchOptions = {}): Promise<WatchResult> {
  const { idleMs, maxMs, isBusy, onHeartbeat, heartbeatMs = 30_000, killGraceMs = 30_000, now = Date.now, sleepGapMs = 15_000, abort } = options;
  const { pid } = child;
  let startedAt = now();
  let lastOutputAt = startedAt;
  let aliveAt = startedAt;
  const limits = [idleMs, maxMs].filter((ms) => ms !== undefined && ms > 0) as number[];
  const tickMs = limits.length ? Math.max(10, Math.min(1000, Math.min(...limits) / 10)) : 1000;
  let seenAt = startedAt;
  let sleptMs = 0;
  /**
   * The wall clock runs on while the computer sleeps, and so does Node's monotonic clock on macOS, so a timer
   * firing far later than scheduled is the sign. The time slept is taken out of the maximum, and the CLI gets a
   * fresh idle window: it has had no chance to print anything yet.
   */
  const catchUp = () => {
    const at = now();
    const late = at - seenAt - tickMs;
    seenAt = at;
    if (late <= sleepGapMs) return;
    sleptMs += late;
    startedAt += late;
    aliveAt = at;
  };

  return new Promise((resolve) => {
    let reason: WatchReason | undefined;
    let stopping = false;
    let settled = false;
    let asking = false;
    const timers: NodeJS.Timeout[] = [];
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    const streams = [child.stdout, child.stderr].filter((stream) => stream !== null);
    const onData = () => { catchUp(); lastOutputAt = aliveAt = now(); };
    for (const stream of streams) stream.on('data', onData);

    const signalGroup = (signal: NodeJS.Signals) => {
      if (pid === undefined) return;
      try {
        process.kill(-pid, signal);
      } catch {
        // Not a group leader: the child is all there is to signal.
        if (!exited()) child.kill(signal);
      }
    };
    const groupAlive = () => {
      if (pid === undefined) return false;
      try {
        process.kill(-pid, 0);
        return true;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    };

    const onExit = () => signalGroup('SIGKILL');
    const forward = (signal: NodeJS.Signals) => {
      signalGroup('SIGTERM');
      release();
      // With no other handler, the signal still has to end this process.
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    };
    const release = () => {
      for (const signal of FORWARDED) process.off(signal, forward);
      process.off('exit', onExit);
    };
    for (const signal of FORWARDED) process.on(signal, forward);
    process.on('exit', onExit);

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      catchUp();
      for (const timer of timers) clearTimeout(timer);
      release();
      // A process that left the group may still hold a pipe: end it so readers are not left waiting.
      for (const stream of streams) {
        if (stream.readableEnded || stream.destroyed) continue;
        stream.once('end', () => stream.destroy());
        stream.push(null);
      }
      resolve({ reason: reason ?? 'exit', code: child.exitCode, signal: child.signalCode, lastOutputAt, sleptMs, error });
    };

    const stop = (why: WatchReason) => {
      reason ??= why;
      if (stopping) return;
      stopping = true;
      signalGroup('SIGTERM');
      const killAt = now() + killGraceMs;
      let killedAt: number | undefined;
      timers.push(setInterval(() => {
        if (exited() && !groupAlive()) finish();
        else if (killedAt === undefined && now() >= killAt) {
          killedAt = now();
          signalGroup('SIGKILL');
        } else if (killedAt !== undefined && now() - killedAt > DRAIN_MS) finish();
      }, 20));
    };

    const aborted = () => { if (!exited()) stop('stopped'); };
    abort?.addEventListener('abort', aborted, { once: true });
    if (abort?.aborted) aborted();

    const drain = () => {
      reason ??= 'exit';
      timers.push(setTimeout(() => stop('exit'), DRAIN_MS));
    };
    child.once('exit', drain);
    child.once('close', () => { if (!stopping) finish(); });
    child.on('error', (error) => { if (pid === undefined) finish(error); });
    if (exited()) {
      if (streams.every((stream) => stream.closed)) finish();
      else drain();
    }
    if (settled) return;

    const idle = async () => {
      if (!idleMs || !streams.length || asking || now() - aliveAt < idleMs) return;
      asking = true;
      let busy = false;
      try {
        busy = (await isBusy?.()) ?? false;
      } catch {
        // A check that fails says nothing; the output is still quiet.
      }
      asking = false;
      catchUp();
      if (settled || stopping || exited() || now() - aliveAt < idleMs) return;
      if (busy) aliveAt = now();
      else stop('idle');
    };
    timers.push(setInterval(() => {
      catchUp();
      if (!limits.length || stopping || exited()) return;
      if (maxMs && now() - startedAt >= maxMs) stop('max');
      else void idle();
    }, tickMs));
    if (onHeartbeat) {
      timers.push(setInterval(() => {
        catchUp();
        try {
          onHeartbeat({ startedAt, lastOutputAt, sleptMs });
        } catch (error) {
          console.error(`Heartbeat failed: ${(error as Error).message}`);
        }
      }, heartbeatMs));
    }
  });
}

// --- Is something it started working? ---------------------------------------

export type ProcessRow = { pid: number; ppid: number; pgid: number; cpuMs: number };

/** `0:01.25` (macOS), `00:00:01` or `2-03:04:05` (Linux) in milliseconds. */
export function parseCpuTime(time: string): number {
  const [clock, days] = time.split('-').reverse();
  const seconds = clock!.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return Math.round((seconds + Number(days ?? 0) * 86_400) * 1000);
}

/** Rows of `ps -A -o pid=,ppid=,pgid=,time=`. */
export function parsePs(output: string): ProcessRow[] {
  return output.split('\n').flatMap((line) => {
    const [pid, ppid, pgid, time] = line.trim().split(/\s+/);
    return time ? [{ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), cpuMs: parseCpuTime(time) }] : [];
  });
}

/** Everything below `pid`, plus orphans still in the group it leads. */
export function descendants(rows: readonly ProcessRow[], pid: number): ProcessRow[] {
  const found = new Set([pid]);
  for (let added = true; added;) {
    added = false;
    for (const row of rows) {
      if (found.has(row.pid) || !(found.has(row.ppid) || row.pgid === pid)) continue;
      found.add(row.pid);
      added = true;
    }
  }
  return rows.filter((row) => row.pid !== pid && found.has(row.pid));
}

/** Linux's ps counts whole seconds; /proc counts hundredths. */
function preciseCpuMs(row: ProcessRow): number {
  if (process.platform !== 'linux') return row.cpuMs;
  try {
    const stat = readFileSync(`/proc/${row.pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return (Number(fields[11]) + Number(fields[12])) * 10;
  } catch {
    return row.cpuMs;
  }
}

function sample(pid: number): Promise<ProcessRow[]> {
  return new Promise((resolve, reject) => {
    const ps = execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid=,time='], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 }, (error, output) => {
      if (error) reject(error);
      else resolve(descendants(parsePs(output).filter((row) => row.pid !== ps.pid), pid).map((row) => ({ ...row, cpuMs: preciseCpuMs(row) })));
    });
  });
}

/**
 * Whether a descendant of `pid` used CPU between two samples. A command waiting on the network or a
 * sleep uses none and reads as inactive. False when `ps` cannot be run.
 */
export async function hasActiveChild(pid: number, { sampleMs = 1000, minCpuMs = Math.max(20, sampleMs * 0.02) } = {}): Promise<boolean> {
  try {
    const before = new Map((await sample(pid)).map((row) => [row.pid, row.cpuMs]));
    await sleep(sampleMs);
    const used = (await sample(pid)).reduce((total, row) => total + Math.max(0, row.cpuMs - (before.get(row.pid) ?? 0)), 0);
    return used >= minCpuMs;
  } catch {
    return false;
  }
}
