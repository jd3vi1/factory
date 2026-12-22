/** Small wrappers around the file system, PATH and Git, shared by init and doctor. */
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

export type ExecResult = { status: number; stdout: string };
export type Exec = (command: string, args: string[], cwd: string) => ExecResult;

/** Run a command without a shell or stdin, with a time limit. A failure is a status, never a throw. */
export const defaultExec: Exec = (command, args, cwd) => {
  try {
    const stdout = execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 15_000,
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return { status: 0, stdout };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    return { status: typeof status === 'number' && status !== 0 ? status : 1, stdout: '' };
  }
};

/** The file's text, or undefined when it can't be read. */
export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A JSON object from a file, or undefined when it is missing, invalid or not an object. */
export function readJsonObject(path: string): Json | undefined {
  const text = readText(path);
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Where `command` would run from: a path is taken relative to `root`, a bare name is looked up on PATH. */
export function findExecutable(command: string, root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const runnable = (file: string) => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
  const windows = process.platform === 'win32';
  const extensions = windows ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
  const bases = command.includes('/') || (windows && command.includes('\\'))
    ? [isAbsolute(command) ? command : join(root, command)]
    : (env.PATH ?? '').split(delimiter).filter(Boolean).map((folder) => join(folder, command));
  for (const base of bases) {
    for (const extension of extensions) {
      const file = base + extension;
      if (existsSync(file) && runnable(file)) return file;
    }
  }
  return undefined;
}
