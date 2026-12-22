/** Keep the runner's own folders out of commits, whatever the project's .gitignore says. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from '../context.ts';

export function ensureIgnored(ctx: Context, dir: string): void {
  try {
    ctx.git('check-ignore', '--quiet', join(dir, 'probe'));
  } catch {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '*\n');
  }
}
