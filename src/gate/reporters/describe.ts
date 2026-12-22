import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import type { Reporter, TestFailure } from './types.ts';

/** A short, readable account of the failures for the next agent attempt and the ticket's usage record. */
export function describeFailures(failures: readonly TestFailure[], limit = 3600): string {
  let text = '';
  for (const [index, { file, name, message }] of failures.entries()) {
    const lines = message.split('\n').filter((line) => !/node_modules|node:internal|site-packages/.test(line));
    const entry = `FAIL ${file} > ${name}\n${lines.slice(0, 8).join('\n')}\n\n`;
    if (text.length + entry.length > limit) {
      text += `…and ${failures.length - index} more; see the log.`;
      break;
    }
    text += entry;
  }
  return text.trim();
}

/** The last `bytes` of a log file, or nothing when there is no log. */
export function logTail(log: string, bytes = 3600): string {
  if (!existsSync(log)) return '';
  const fd = openSync(log, 'r');
  try {
    const size = fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, bytes));
    readSync(fd, tail, 0, tail.length, size - tail.length);
    return stripVTControlCharacters(tail.toString()).trim();
  } finally {
    closeSync(fd);
  }
}

/** Every failure is a timeout: worth one rerun on a quiet machine before blaming the change. */
export const onlyTimeouts = (reporter: Reporter, failures: readonly TestFailure[]) =>
  failures.length > 0 && failures.every((failure) => reporter.isTimeout(failure));
