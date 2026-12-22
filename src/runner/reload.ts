/**
 * Restart the runner when a rebase or a pull changes its own code or its config. Node keeps the modules it
 * loaded at start, so without a restart the run goes on with the old code against the new files.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { CONFIG_FILE } from '../config/defaults.ts';
import { painter, useColor } from '../style.ts';

/** The installed package's code: `dist`, or `src` in this repository. */
export const PACKAGE_DIR = resolve(import.meta.dirname, '..');
export const CLI_PATH = join(PACKAGE_DIR, `cli${extname(import.meta.filename)}`);

/** Set on a restarted runner to the fingerprint it restarted for, so it never restarts twice for the same code. */
export const RELOAD_ENV = 'FACTORY_RELOADED';

/** A hash of the runner's code (every file under `dir`, when given) and the project's config file. */
export function runnerFingerprint(dir: string | undefined, configFile: string): string {
  const hash = createHash('sha256');
  const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]);
  for (const file of [...(dir ? walk(dir).sort() : []), configFile]) {
    if (!existsSync(file)) continue;
    hash.update(dir ? relative(dir, file) : '').update('\0').update(readFileSync(file)).update('\0');
  }
  return hash.digest('hex');
}

/**
 * When the runner's code on disk differs from the code this process loaded, run it again with the same arguments
 * and return its status. Returns false (nothing to do) when the code is unchanged or a restart for it already ran.
 */
export function restartIfChanged(
  loaded: string, current: string, log: (line: string) => void,
  exec: (env: NodeJS.ProcessEnv) => number = (env) =>
    spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit', env }).status ?? 1,
): false | number {
  if (current === loaded || process.env[RELOAD_ENV] === current) return false;
  log('The runner\'s own code or config changed; restarting it to carry on with the new version.');
  return exec({ ...process.env, [RELOAD_ENV]: current });
}

/** Call now to remember the code in use; call the result after anything that can move files. It exits if it restarted. */
export function createReloader(ctx: Context): () => void {
  // Only a package inside the project can be changed by a pull or rebase of it.
  const within = relative(realpathSync(ctx.root), realpathSync(PACKAGE_DIR));
  const dir = within.startsWith('..') || isAbsolute(within) ? undefined : PACKAGE_DIR;
  const onDisk = () => runnerFingerprint(dir, join(ctx.root, CONFIG_FILE));
  const loaded = onDisk();
  return () => {
    const status = restartIfChanged(loaded, onDisk(), (line) => ctx.log(painter(useColor()).dim(line)));
    if (status !== false) process.exit(status);
  };
}
