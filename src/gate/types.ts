export type TestFailure = { file: string; name: string; message: string };

export type GateResult =
  | { ok: true; seconds: number; flaky: TestFailure[] }
  | { ok: false; seconds: number; step: string; command: string; failures: TestFailure[]; excerpt: string };
