/**
 * What a run session has spent, one line per event in `ledger.jsonl`. Several runs share it, so a hold is taken
 * under a lock. A hold that is never settled keeps counting at its estimate: the money may be gone.
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CostUnit } from '../usage/usage.ts';

export type Entry = {
  key: string;
  ticket: string;
  unit: CostUnit;
  amount: number;
  /** `held` before an attempt, `spent` after it. */
  state: 'held' | 'spent';
  /** The amount is the estimate, because no cost in this unit was recorded. */
  estimated: boolean;
};

const FILE = 'ledger.jsonl';
/** A lock older than this was left by a run that died holding it. */
const STALE_MS = 30_000;

export function record(dir: string, entry: Entry): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, FILE), JSON.stringify(entry) + '\n');
}

/** Each hold, replaced by what it was settled with. */
export function entries(dir: string): Entry[] {
  let text: string;
  try {
    text = readFileSync(join(dir, FILE), 'utf8');
  } catch {
    return [];
  }
  const byKey = new Map<string, Entry>();
  for (const line of text.split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as Entry;
    byKey.set(entry.key, entry);
  }
  return [...byKey.values()];
}

export function spent(dir: string, unit: CostUnit, ticket?: string): number {
  return entries(dir).filter((e) => e.unit === unit && (ticket === undefined || e.ticket === ticket)).reduce((total, e) => total + e.amount, 0);
}

export function locked<T>(dir: string, use: () => T): T {
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'ledger.lock');
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > STALE_MS) rmSync(lock, { recursive: true, force: true });
      } catch {
        // Released meanwhile.
      }
      Atomics.wait(wait, 0, 0, 20);
    }
  }
  try {
    return use();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
