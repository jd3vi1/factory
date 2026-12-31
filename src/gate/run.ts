/**
 * The project's own checks, cheapest first: the gate, or the shorter quick check. Each step's reporter
 * summarises failures and says which are only timeouts, worth one focused rerun.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { GateStep } from '../config/schema.ts';
import type { Context } from '../context.ts';
import { startSleepMeter, type SleepMeter } from '../runner/sleep.ts';
import { painter, useColor } from '../style.ts';
import { duration, stamp } from '../times.ts';
import { describeFailures, logTail, onlyTimeouts } from './reporters/describe.ts';
import { reporterFor } from './reporters/index.ts';
import { describeStep, progressOf, type GateProgress } from './progress.ts';
import type { GateResult, StepTime, TestFailure } from './types.ts';

/** With `maxSeconds`, the command gets a process group of its own, so that what it started is stopped with it. */
function execute(ctx: Context, fd: number, title: string, command: string, args: string[], maxSeconds?: number): boolean | 'stopped' {
  writeSync(fd, `\n$ ${command} ${args.join(' ')}\n`);
  const { dim } = painter(useColor());
  ctx.log(`${dim(stamp(new Date(), ctx.env))}  ${dim('›')} ${title}`);
  const started = Date.now();
  const result = spawnSync(command, args, { cwd: ctx.root, env: ctx.env, stdio: ['ignore', fd, fd],
    ...maxSeconds !== undefined && { timeout: maxSeconds * 1000, killSignal: 'SIGKILL' as const, detached: process.platform !== 'win32' } });
  if (maxSeconds !== undefined && (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    try { process.kill(-result.pid, 'SIGKILL'); } catch { /* Nothing of it is left. */ }
    writeSync(fd, `\nStopped after ${maxSeconds}s.\n`);
    ctx.log(dim(`${stamp(new Date(), ctx.env)}    stopped after ${duration(maxSeconds)}, its limit; left to the gate`));
    return 'stopped';
  }
  if (result.error) throw new Error(`Step "${title}" could not start ${command}: ${result.error.message}. Fix it in factory.config.json.`);
  const took = (Date.now() - started) / 1000;
  if (took >= 5) ctx.log(`${dim(stamp(new Date(), ctx.env))}    ${result.status === 0 ? 'passed' : 'failed'} after ${duration(took)}`);
  return result.status === 0;
}

/** Run `steps` in the project root, writing every step's output to `log`. */
export function runGate(
  ctx: Context, log: string, steps: readonly (GateStep & { maxSeconds?: number })[] = ctx.config.gate, label = 'gate', startMeter: () => SleepMeter = startSleepMeter,
  /** Told before each step. */
  onStep?: (progress: GateProgress) => void,
): GateResult {
  // The wall clock, less the time slept: the monotonic clock counts sleep on some systems and not on others.
  const meter = startMeter();
  const clock = () => ({ at: Date.now(), slept: meter.read() });
  type Clock = ReturnType<typeof clock>;
  const since = (from: Clock) => Math.max(0, Math.round((Date.now() - from.at - (meter.read() - from.slept)) / 1000));
  const started = clock();
  const timings: StepTime[] = [];
  const load = Math.round(loadavg()[0]! * 100) / 100;
  const timing = () => {
    const slept = Math.round((meter.read() - started.slept) / 1000);
    return { seconds: since(started), steps: timings, load, ...(slept > 0 ? { sleptSeconds: slept } : {}) };
  };
  const fd = openSync(log, 'w');
  try {
    ctx.log(`${painter(useColor()).bold(`Running the ${label}`)} ${painter(useColor()).dim(`(log: ${log})`)}`);
    const flaky: TestFailure[] = [];
    const stopped: string[] = [];
    const progress = progressOf(ctx, steps);
    for (const [index, step] of steps.entries()) {
      const at = progress(index);
      onStep?.(at);
      const { name, run, rerunTimeouts } = step;
      const [command, ...args] = run;
      const reporter = reporterFor(step.report ?? 'plain');
      // Before every run, so that a report left by an earlier one is never read.
      const prepare = () => reporter.prepare({
        reportPath: resolve(dirname(log), `report-${index}.${reporter.id === 'junit' ? 'xml' : 'json'}`),
        configuredReport: step.reportFile, command: [...run], root: ctx.root,
      });
      const read = (reportPath: string | undefined) => reporter.read({ reportPath, log, root: ctx.root });
      const prepared = prepare();
      const stepStarted = clock();
      const timed = () => timings.push({ name, seconds: since(stepStarted) });
      const passed = execute(ctx, fd, describeStep(at), command, [...args, ...prepared.args], step.maxSeconds);
      if (passed === 'stopped') stopped.push(name);
      if (passed) { timed(); continue; }

      let failures = read(prepared.reportPath);
      if (rerunTimeouts && reporter.rerunArgs && onlyTimeouts(reporter, failures)) {
        const files = [...new Set(failures.map(({ file }) => file))];
        const again = prepare();
        if (execute(ctx, fd, `${name} rerun (${files.length} files)…`, command, [...args, ...again.args, ...reporter.rerunArgs(files)])) {
          writeSync(fd, `\nTimeouts passed alone: ${failures.map((failure) => failure.name).join('; ')}\n`);
          flaky.push(...failures);
          timed();
          continue;
        }
        const second = read(again.reportPath);
        if (second.length) failures = second;
      }
      timed();
      return {
        ok: false, ...timing(), step: name, command: run.join(' '), failures,
        excerpt: `${run.join(' ')} failed. Log: ${log}\n${failures.length ? describeFailures(failures) : logTail(log)}`,
      };
    }
    return { ok: true, ...timing(), flaky, ...stopped.length && { stopped } };
  } finally {
    meter.stop();
    closeSync(fd);
  }
}

/** Where the quick check writes, beside the gate's log. */
export const quickLog = (logDir: string) => join(logDir, 'quick-check.log');
