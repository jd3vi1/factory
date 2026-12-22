/**
 * The runner's final gate: the project's own checks, cheapest first. A structured report summarises
 * failures and identifies timeout-only failures for a focused retry.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { painter, useColor } from '../style.ts';
import { describeFailures, logTail } from './describe.ts';
import type { GateResult, TestFailure } from './types.ts';
import { clearReport, onlyTimeouts, readReport, vitestArgs } from './vitest.ts';

function step(ctx: Context, fd: number, title: string, command: string, args: string[]): boolean {
  writeSync(fd, `\n$ ${command} ${args.join(' ')}\n`);
  ctx.log(`  ${painter(useColor()).dim('›')} ${title}…`);
  const result = spawnSync(command, args, { cwd: ctx.root, env: ctx.env, stdio: ['ignore', fd, fd] });
  if (result.error) throw new Error(`Gate step "${title}" could not start ${command}: ${result.error.message}. Fix "gate" in factory.config.json.`);
  return result.status === 0;
}

/** Run the gate in the project root, writing every step's output to `log`. */
export function runGate(ctx: Context, log: string): GateResult {
  const started = performance.now();
  const seconds = () => Math.round((performance.now() - started) / 1000);
  const reportPath = resolve(dirname(log), 'vitest.json');
  const fd = openSync(log, 'w');
  try {
    ctx.log(`${painter(useColor()).bold('Running the gate')} ${painter(useColor()).dim(`(log: ${log})`)}`);
    const flaky: TestFailure[] = [];
    for (const { name, run: [command, ...args], report, rerunTimeouts } of ctx.config.gate) {
      const vitest = report === 'vitest-json';
      if (vitest) clearReport(reportPath);
      if (step(ctx, fd, name, command, vitest ? [...args, ...vitestArgs(reportPath)] : args)) continue;
      const failed = (failures: TestFailure[], detail: string): GateResult => ({
        ok: false, seconds: seconds(), step: name, command: [command, ...args].join(' '), failures,
        excerpt: `${[command, ...args].join(' ')} failed. Log: ${log}\n${detail}`,
      });
      if (!vitest) return failed([], logTail(log));
      let failures = readReport(reportPath, ctx.root);
      if (rerunTimeouts && onlyTimeouts(failures)) {
        const files = [...new Set(failures.map(({ file }) => file))];
        clearReport(reportPath);
        if (step(ctx, fd, `${name} rerun (${files.length} files, one worker)`, command, [...args, ...vitestArgs(reportPath, files)])) {
          writeSync(fd, `\nTimeouts passed alone: ${failures.map(({ name }) => name).join('; ')}\n`);
          flaky.push(...failures);
          continue;
        }
        const again = readReport(reportPath, ctx.root);
        if (again.length) failures = again;
      }
      return failed(failures, failures.length ? describeFailures(failures) : logTail(log));
    }
    clearReport(join(dirname(log), 'vitest.json'));
    return { ok: true, seconds: seconds(), flaky };
  } finally {
    closeSync(fd);
  }
}
