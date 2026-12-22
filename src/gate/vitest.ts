/** Vitest's JSON report: which tests failed, and which failures are only timeouts. */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import type { TestFailure } from './types.ts';

export type VitestReport = {
  testResults?: {
    name: string;
    status?: string;
    message?: string;
    assertionResults?: { status: string; fullName: string; failureMessages?: string[] }[];
  }[];
};

const TIMEOUT = /\b(?:Test|Hook) timed out in \d+ms/;

/** Failed tests in a Vitest JSON report, plus files that failed outside any test (import or hook errors). */
export function readFailures(report: VitestReport, root: string): TestFailure[] {
  return (report.testResults ?? []).flatMap((file) => {
    const path = file.name.startsWith(root) ? file.name.slice(root.length).replace(/^\//, '') : file.name;
    const failed = (file.assertionResults ?? []).filter(({ status }) => status === 'failed').map((test) => ({
      file: path,
      name: test.fullName,
      message: stripVTControlCharacters(test.failureMessages?.[0] ?? '').trim(),
    }));
    if (!failed.length && file.status === 'failed') return [{ file: path, name: '(file)', message: (file.message ?? 'failed').trim() }];
    return failed;
  });
}

/** Every failure is a test or hook timeout: worth one rerun on a quiet machine before blaming the change. */
export const onlyTimeouts = (failures: readonly TestFailure[]) =>
  failures.length > 0 && failures.every(({ message }) => TIMEOUT.test(message));

/** The arguments that make Vitest write its report, and for a rerun run only `files`, one worker at a time. */
export const vitestArgs = (report: string, files: readonly string[] = []) => [
  '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, ...files.length ? ['--maxWorkers=1', ...files] : [],
];

export const clearReport = (report: string) => rmSync(report, { force: true });

export const readReport = (report: string, root: string): TestFailure[] =>
  existsSync(report) ? readFailures(JSON.parse(readFileSync(report, 'utf8')) as VitestReport, root) : [];
