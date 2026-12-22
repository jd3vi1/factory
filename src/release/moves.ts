/**
 * Main may move under a working agent only because the runner moved it (another run's merge or release). Each
 * such move is noted beside the locks, so anything else that moves main still stops the run.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';
import { isBasedOn, mainRef } from '../git/branches.ts';
import { commonDir } from '../lock/runner.ts';

export function noteMain(ctx: Context): void {
  mkdirSync(commonDir(ctx), { recursive: true });
  appendFileSync(join(commonDir(ctx), 'main-moves'), `${ctx.git('rev-parse', mainRef(ctx))}\n`);
}

/** Whether main went from `base` to where it is now by the runner's own hand. */
export function movedByRunner(ctx: Context, base: string): boolean {
  const now = ctx.git('rev-parse', mainRef(ctx));
  try {
    return readFileSync(join(commonDir(ctx), 'main-moves'), 'utf8').split('\n').includes(now) && isBasedOn(ctx.git, base, now);
  } catch {
    return false;
  }
}
