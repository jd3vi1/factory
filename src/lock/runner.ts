/** The runner's locks: one a ticket, one a checkout, and one for anything that moves main. */
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Context } from '../context.ts';
import { adoptLock, describeOwner, tryLock, type Lock, type Owner } from './lock.ts';

/** Set by a parent on the runner it starts: `name:token` pairs it holds for the child. */
export const LOCKS_ENV = 'FACTORY_LOCKS';

/** Another run holds it, so this one does nothing. Exit status 4. */
export class Taken extends Error {
  readonly exitCode = 4;
}

export const commonDir = (ctx: Context) => resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir'), 'factory');
export const locksDir = (ctx: Context) => join(commonDir(ctx), 'locks');
export const ticketLockName = (id: string) => `ticket-${id}`;

/** Take `name`, adopting it when a parent already holds it for this process. */
export function acquire(ctx: Context, name: string): Lock | { holder: Owner } {
  const given = (ctx.env[LOCKS_ENV] ?? '').split(',').find((pair) => pair.startsWith(`${name}:`));
  return (given && adoptLock(locksDir(ctx), name, given.slice(name.length + 1))) || tryLock(locksDir(ctx), name);
}

export function lockTicket(ctx: Context, id: string): Lock {
  const lock = acquire(ctx, ticketLockName(id));
  // What a parent handed over is for this process only, not for what the agent starts.
  delete ctx.env[LOCKS_ENV];
  if ('holder' in lock) throw new Taken(`${id} is being run by another process (${describeOwner(lock.holder)}). Nothing was done. See ${ctx.commands.tickets} status.`);
  return lock;
}

/** Two runs in one checkout would switch branches under each other. */
export function lockCheckout(ctx: Context): Lock {
  const name = `checkout-${createHash('sha256').update(realpathSync(ctx.root)).digest('hex').slice(0, 12)}`;
  const lock = acquire(ctx, name);
  if ('holder' in lock) {
    throw new Taken(`Another run is working in this checkout (${describeOwner(lock.holder)}). Wait for it, or run several tickets side by side with ${ctx.commands.run} --parallel 2.`);
  }
  return lock;
}

const waitLimit = (ctx: Context) => Number(ctx.env.FACTORY_LOCK_WAIT_MS) || ctx.config.release.lockWaitMinutes * 60_000;

/** Run `work` as the only process moving main or releasing. `onWait` is told once, when it has to queue. */
export async function withReleaseLock<T>(ctx: Context, work: () => T | Promise<T>, onWait?: (holder: Owner) => void): Promise<T> {
  const started = Date.now();
  const limit = waitLimit(ctx);
  let told = false;
  for (;;) {
    const lock = acquire(ctx, 'release');
    if (!('holder' in lock)) {
      try {
        return await work();
      } finally {
        lock.release();
      }
    }
    if (!told) {
      told = true;
      ctx.log(`Waiting for the release lock, held by ${describeOwner(lock.holder)}.`);
      onWait?.(lock.holder);
    }
    if (Date.now() - started >= limit) {
      throw new Error(`Gave up waiting for the release lock after ${Math.round(limit / 1000)} s; it is held by ${describeOwner(lock.holder)}. Nothing was released. `
        + `Rerun when that run ends. If it is stuck, stop it; if it ran on another computer and is gone, delete ${join(locksDir(ctx), 'release.lock')}. Raise release.lockWaitMinutes to wait longer.`);
    }
    await sleep(200);
  }
}
