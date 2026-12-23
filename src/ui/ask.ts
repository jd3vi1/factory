/** A command that only looks, in a process of its own: the board goes on answering while it asks around. */
import { execFile } from 'node:child_process';
import type { Context } from '../context.ts';
import { NTFY_TOKEN_ENV, NTFY_URL_ENV } from '../notify/send.ts';
import { CLI_PATH } from '../runner/reload.ts';

/** What `factory <args>` prints as JSON, whatever it exits with. Rejects with what it said when it printed none. */
export function askFactory(ctx: Context, args: readonly string[]): Promise<unknown> {
  const env: NodeJS.ProcessEnv = { ...ctx.env, NO_COLOR: '1' };
  delete env.FORCE_COLOR;
  delete env[NTFY_URL_ENV];
  delete env[NTFY_TOKEN_ENV];
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [...process.execArgv, CLI_PATH, ...args], { cwd: ctx.root, env, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error(stderr.trim().replace(/^✖ /, '') || error?.message));
      }
    });
  });
}
