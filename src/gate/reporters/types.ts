export type TestFailure = { file: string; name: string; message: string };

/** Extra arguments for the test command, and where its report lands. */
export type ReporterRun = { args: string[]; reportPath?: string };

export type PrepareOptions = {
  /** Where the runner would like the report to be written. */
  reportPath: string;
  /** A report path the project configured, for commands that write their own report. */
  configuredReport?: string;
  /** The test command, so a reporter can add its flag to the commands it recognises. */
  command?: string[];
  /** What relative report paths are resolved against. Defaults to the current directory. */
  root?: string;
};

/**
 * Reads the results of one test step.
 *
 * Stale reports: `prepare` deletes the report at the path it returns, so call it before every run,
 * reruns included. A run that writes nothing therefore reads as no failures, never as the last run's.
 * Nothing else deletes reports: the file stays after the run for a person to inspect.
 */
export interface Reporter {
  id: 'vitest-json' | 'junit' | 'plain';
  prepare(options: PrepareOptions): ReporterRun;
  read(options: { reportPath?: string; log: string; root: string }): TestFailure[];
  isTimeout(failure: TestFailure): boolean;
  /** Absent: no focused rerun. */
  rerunArgs?(files: string[]): string[];
}
