/** `verify <kind>`: run one focused check, keep its full log on disk and print only what matters. */
import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, mkdtempSync, openSync, readSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Context } from '../context.ts';

/** Returns the exit status. */
export function runVerify(ctx: Context, kind: string | undefined, args: string[]): number {
  const { commands, logPrefix, summaryPattern } = ctx.config.verify;
  const kinds = Object.keys(commands);
  const help = kind === '--help' || kind === '-h';
  const found = kind && Object.hasOwn(commands, kind) ? commands[kind] : undefined;
  if (!found) {
    ctx.log(kinds.length
      ? `Usage: ${ctx.commands.verify} <${kinds.join('|')}> <arguments...>`
      : 'No focused checks are configured. Add them under "verify.commands" in factory.config.json.');
    return help ? 0 : 2;
  }
  const log = join(mkdtempSync(join(tmpdir(), logPrefix)), `${kind}.log`);
  const fd = openSync(log, 'w+');
  const started = performance.now();
  const [command, ...commandArgs] = found.run;
  const result = spawnSync(command, [...commandArgs, ...args], { cwd: ctx.root, env: ctx.env, stdio: ['ignore', fd, fd] });
  const elapsed = ((performance.now() - started) / 1000).toFixed(1);
  const size = fstatSync(fd).size;
  const tail = Buffer.alloc(Math.min(size, 4000));
  readSync(fd, tail, 0, tail.length, size - tail.length);
  closeSync(fd);

  const output = stripVTControlCharacters(tail.toString()).trim();
  const reportedFailure = found.failurePattern && new RegExp(found.failurePattern, 'm').test(output);
  const success = result.status === 0 && !reportedFailure;
  ctx.log(`${kind} ${success ? 'passed' : 'failed'} in ${elapsed}s (log: ${log})`);
  if (success) {
    const summaryLine = new RegExp(summaryPattern);
    const summary = output.split(/\r?\n/).filter((line) => summaryLine.test(line));
    if (summary.length) ctx.log(summary.join('\n'));
    return 0;
  }
  if (output) console.error(output);
  if (result.error || result.signal) console.error(result.error?.message ?? result.signal);
  return result.status || 1;
}
