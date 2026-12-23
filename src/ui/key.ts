/** The key of a board served through a proxy, kept so that a phone stays signed in when the board restarts. */
import { randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Context } from '../context.ts';

/** In the Git folder, so it is never committed. The read-only board has its own: its address must not open the other. */
export const keyFile = (ctx: Context, readOnly: boolean) =>
  resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir'), readOnly ? 'factory-ui-key-read-only' : 'factory-ui-key');

export function keptKey(ctx: Context, readOnly: boolean): string {
  const file = keyFile(ctx, readOnly);
  try {
    const kept = readFileSync(file, 'utf8').trim();
    if (/^[\w-]{32,}$/.test(kept)) {
      chmodSync(file, 0o600);
      return kept;
    }
  } catch {
    // None yet.
  }
  const key = randomBytes(24).toString('base64url');
  writeFileSync(file, `${key}\n`, { mode: 0o600 });
  chmodSync(file, 0o600); // `mode` only counts for a new file.
  return key;
}
