/**
 * The project's own checks, cheapest first: the gate, or the shorter quick check. Each step's reporter
 * summarises failures and says which are only timeouts, worth one focused rerun.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { GateStep } from '../config/schema.ts';
import type { Context } from '../context.ts';
import { painter, useColor } from '../style.ts';
import { describeFailures, logTail, onlyTimeouts } from './reporters/describe.ts';
import { reporterFor } from './reporters/index.ts';
import type { GateResult, TestFailure } from './types.ts';

function execute(ctx: Context, fd: number, title: string, command: string, args: string[]): boolean {
  writeSync(fd, `\n$ ${command} ${args.join(' ')}\n`);
  ctx.log(`  ${painter(useColor()).dim('›')} ${title}…`);
  const result = spawnSync(command, args, { cwd: ctx.root, env: ctx.env, stdio: ['ignore', fd, fd] });
  if (result.error) throw new Error(`Step "${title}" could not start ${command}: ${result.error.message}. Fix it in factory.config.json.`);
  return result.status === 0;
}

/** Run `steps` in the project root, writing every step's output to `log`. */
export function runGate(ctx: Context, log: string, steps: readonly GateStep[] = ctx.config.gate, label = 'gate'): GateResult {
  const started = performance.now();
  const seconds = () => Math.round((performance.now() - started) / 1000);
  const fd = openSync(log, 'w');
  try {
    ctx.log(`${painter(useColor()).bold(`Running the ${label}`)} ${painter(useColor()).dim(`(log: ${log})`)}`);
    const flaky: TestFailure[] = [];
    for (const [index, step] of steps.entries()) {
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
      if (execute(ctx, fd, name, command, [...args, ...prepared.args])) continue;

      let failures = read(prepared.reportPath);
      if (rerunTimeouts && reporter.rerunArgs && onlyTimeouts(reporter, failures)) {
        const files = [...new Set(failures.map(({ file }) => file))];
        const again = prepare();
        if (execute(ctx, fd, `${name} rerun (${files.length} files)`, command, [...args, ...again.args, ...reporter.rerunArgs(files)])) {
          writeSync(fd, `\nTimeouts passed alone: ${failures.map((failure) => failure.name).join('; ')}\n`);
          flaky.push(...failures);
          continue;
        }
        const second = read(again.reportPath);
        if (second.length) failures = second;
      }
      return {
        ok: false, seconds: seconds(), step: name, command: run.join(' '), failures,
        excerpt: `${run.join(' ')} failed. Log: ${log}\n${failures.length ? describeFailures(failures) : logTail(log)}`,
      };
    }
    return { ok: true, seconds: seconds(), flaky };
  } finally {
    closeSync(fd);
  }
}

/** Where the quick check writes, beside the gate's log. */
export const quickLog = (logDir: string) => join(logDir, 'quick-check.log');
