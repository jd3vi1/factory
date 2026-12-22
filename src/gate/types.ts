import type { TestFailure } from './reporters/types.ts';

export type { TestFailure };

export type GateResult =
  | { ok: true; seconds: number; flaky: TestFailure[] }
  | { ok: false; seconds: number; step: string; command: string; failures: TestFailure[]; excerpt: string };
