/** Find and read a project's config. Nothing here runs at import time. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { CONFIG_FILE } from './defaults.ts';
import { configSchema, type Config } from './schema.ts';

/** The nearest folder at or above `cwd` that holds factory.config.json. */
export function findRoot(cwd: string): string | undefined {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

export function parseConfig(data: unknown, filename = CONFIG_FILE): Config {
  const result = configSchema.safeParse(data);
  if (!result.success) {
    const fields = result.error.issues.flatMap((issue) => issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => `${[...issue.path, key].join('.')}: unknown field`)
      : [`${issue.path.join('.') || '(root)'}: ${issue.message}`]);
    throw new Error(`${filename}: ${fields.join('; ')}`);
  }
  const { paths } = result.data;
  return { ...result.data, paths: { ...paths, board: paths.board ?? `${paths.tickets}/BOARD.md` } };
}

export function loadConfig(root: string): Config {
  const filename = join(root, CONFIG_FILE);
  const source = readFileSync(filename, 'utf8');
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(`${filename}: invalid JSON`, { cause: error });
  }
  return parseConfig(data, filename);
}
