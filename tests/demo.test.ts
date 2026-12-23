/** The demo, run as a person runs it with the stub agent: the whole loop, one retry, and nothing left behind. */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

type Row = { id: string; finished: boolean; attempts: number; firstPass: boolean; heldBack: string };
type Results = { ok: boolean; stub: boolean; kept: boolean; folder: string; tickets: Row[]; totals: { completed: number; firstPass: number; personNeeded: number } };

const demo = () => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
  const child = execFile(process.execPath, [resolve(import.meta.dirname, '../demo/run.mjs'), '--json'], { encoding: 'utf8', timeout: 120_000 }, (_error, stdout, stderr) => {
    done({ status: child.exitCode, stdout, stderr });
  });
});

describe('demo/run.mjs', () => {
  it('finishes five tickets with one retry, passes the held-back tests and removes its folder', { timeout: 150_000 }, async () => {
    const run = await demo();
    expect(run.status, run.stderr).toBe(0);
    const results = JSON.parse(run.stdout) as Results;
    expect(results).toMatchObject({ ok: true, stub: true, kept: false, totals: { completed: 5, firstPass: 4, personNeeded: 0 } });
    expect(results.tickets.map(({ finished, heldBack }) => finished && heldBack)).toEqual(Array(5).fill('pass'));
    expect(results.tickets.map(({ id, attempts }) => `${id}:${attempts}`)).toEqual(['T-001:1', 'T-002:1', 'T-003:2', 'T-004:1', 'T-005:1']);
    expect(run.stderr).toContain('Retrying T-003 with the gate failure.');
    expect(existsSync(results.folder)).toBe(false);
  });
});
