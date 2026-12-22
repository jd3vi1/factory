import { freshReport, fromRoot, plainText, readReport } from './files.ts';
import type { Reporter, TestFailure } from './types.ts';

type VitestReport = {
  testResults?: {
    name: string;
    status?: string;
    message?: string;
    assertionResults?: { status: string; fullName: string; failureMessages?: string[] }[];
  }[];
};

const TIMEOUT = /\b(?:Test|Hook) timed out in \d+ms/;

/** Failed tests in a Vitest JSON report, plus files that failed outside any test (import or hook errors). */
export function readVitestFailures(report: VitestReport, root: string): TestFailure[] {
  return (report.testResults ?? []).flatMap((file) => {
    const path = fromRoot(file.name, root);
    const failed = (file.assertionResults ?? []).filter(({ status }) => status === 'failed').map((test) => ({
      file: path,
      name: test.fullName,
      message: plainText(test.failureMessages?.[0] ?? ''),
    }));
    if (!failed.length && file.status === 'failed') return [{ file: path, name: '(file)', message: plainText(file.message || 'failed') }];
    return failed;
  });
}

export const vitestJson: Reporter = {
  id: 'vitest-json',
  prepare({ reportPath, configuredReport, root }) {
    const path = freshReport(configuredReport ?? reportPath, root);
    return { args: ['--reporter=default', '--reporter=json', `--outputFile.json=${path}`], reportPath: path };
  },
  read({ reportPath, root }) {
    const text = readReport(reportPath, root);
    if (!text) return [];
    try {
      return readVitestFailures(JSON.parse(text) as VitestReport, root);
    } catch (error) {
      // A run killed while writing leaves half a file: the log is the evidence then.
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  },
  isTimeout: ({ message }) => TIMEOUT.test(message),
  rerunArgs: (files) => ['--maxWorkers=1', ...files],
};
