import type { TestFailure } from './reporters/types.ts';

export type { TestFailure };

export type StepTime = { name: string; seconds: number };

/** `seconds` are awake seconds; the time slept is apart. */
type Timing = { seconds: number; steps: StepTime[]; sleptSeconds?: number; load: number };

export type GateResult = Timing & (
  | { ok: true; flaky: TestFailure[]; /** Steps cut off at their `maxSeconds`: neither passed nor failed. */ stopped?: string[] }
  | { ok: false; step: string; command: string; failures: TestFailure[]; excerpt: string });
