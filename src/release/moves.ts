/**
 * Main may move under a working agent only because the runner moved it (another run's merge or release). Each
 * such move is noted beside the locks, so anything else that moves main still stops the run.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isBasedOn, mainRef } from '../git/branches.ts';
import { lockHolder } from '../lock/lock.ts';
import { commonDir, locksDir } from '../lock/runner.ts';

export function noteMain(ctx: Context): void {
  mkdirSync(commonDir(ctx), { recursive: true });
  appendFileSync(join(commonDir(ctx), 'main-moves'), `${ctx.git('rev-parse', mainRef(ctx))}\n`);
}

const noted = (ctx: Context, sha: string) => {
  try {
    return readFileSync(join(commonDir(ctx), 'main-moves'), 'utf8').split('\n').includes(sha);
  } catch {
    return false;
  }
};

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Whether main went from `base` to where it is now by the runner's own hand. A move is made and noted under the
 * release lock, so one not noted yet is waited for while another process holds that lock.
 */
export function movedByRunner(ctx: Context, base: string): boolean {
  const now = ctx.git('rev-parse', mainRef(ctx));
  const until = Date.now() + 60_000;
  for (;;) {
    const busy = lockHolder(locksDir(ctx), 'release');
    if (noted(ctx, now)) return isBasedOn(ctx.git, base, now);
    if (!busy || busy.pid === process.pid || Date.now() > until) return false;
    pause(100);
  }
}
