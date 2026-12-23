import { execFileSync, spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { hasActiveChild, watchProcess, type Heartbeat } from './watch.ts';

const executable = (path: string) => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };

/**
 * Where an agent CLI lives. The PATH first, then the places installers put it, including every nvm Node version:
 * switching Node versions drops a globally installed CLI from the PATH, which is how `spawn claude ENOENT` happens.
 * `<NAME>_BIN` (CLAUDE_BIN, CODEX_BIN, AGY_BIN) overrides everything.
 */
export function resolveCommand(command: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): string | undefined {
  const override = env[`${command.toUpperCase()}_BIN`];
  if (override) return executable(override) ? override : undefined;
  const nvm = join(home, '.nvm', 'versions', 'node');
  const versions = existsSync(nvm) ? readdirSync(nvm).sort().reverse().map((v) => join(nvm, v, 'bin')) : [];
  const dirs = [...(env.PATH ?? '').split(delimiter), join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, 'Library', 'pnpm'),
    '/opt/homebrew/bin', '/usr/local/bin', ...versions].filter(Boolean);
  for (const dir of dirs) if (executable(join(dir, command))) return join(dir, command);
  return undefined;
}

/** `1.2.3` from `<command> --version`, or undefined when it cannot say. */
export function cliVersion(command: string, cwd: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const found = resolveCommand(command, env);
  if (!found) return undefined;
  try {
    return /\d+\.\d+\.\d+[\w.-]*/.exec(execFileSync(found, ['--version'], { cwd, encoding: 'utf8', env, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[0];
  } catch {
    return undefined;
  }
}

/** How long a stopped CLI gets to exit after SIGTERM before it is killed outright. */
const KILL_GRACE_MS = 30_000;

export type LaunchOptions = {
  /** File to save every stdout line to. */
  trace?: string;
  /** Stop after this long, whatever it is doing. */
  maxMs?: number;
  /** Stop after this long with no output and nothing it started using CPU. */
  idleMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Called every half minute while it runs, with when it last printed. */
  onHeartbeat?: (beat: Heartbeat) => void;
  now?: () => number;
  /** Stops it, as a time limit would. The failure is then `stopped`. */
  signal?: AbortSignal;
  /** Given its stderr too, which is still echoed. */
  onStderr?: (text: string) => void;
};

const after = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

/**
 * Run a CLI that prints one JSON event a line on stdout. Non-JSON lines are echoed to stderr, as is its stderr.
 * Resolves once the process has ended.
 */
export async function runJsonLines(
  command: string,
  args: string[],
  cwd: string,
  onEvent: (event: Record<string, unknown>) => void,
  { trace, maxMs, idleMs, env = process.env, onHeartbeat, now, signal: abort, onStderr }: LaunchOptions = {},
): Promise<{ launched: boolean; failure?: string; sleptSeconds?: number }> {
  const found = resolveCommand(command, env);
  if (!found) return { launched: false, failure: `${command} CLI not found (ENOENT). Install it, put it on the PATH, or set ${command.toUpperCase()}_BIN=/path/to/${command}` };
  if (!existsSync(cwd)) return { launched: false, failure: `working directory ${cwd} is missing (ENOENT)` };
  if (trace) mkdirSync(dirname(trace), { recursive: true });
  const traceFd = trace ? openSync(trace, 'w') : undefined;
  // Its own process group, so that stopping it stops what it started too.
  const child = spawn(found, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const { pid } = child;
  const watched = watchProcess(child, {
    maxMs, idleMs, onHeartbeat, now, abort, killGraceMs: KILL_GRACE_MS,
    isBusy: () => (pid === undefined ? false : hasActiveChild(pid)),
  });
  child.stderr.on('data', (chunk: Buffer) => { process.stderr.write(chunk); onStderr?.(chunk.toString()); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const drained = new Promise<void>((resolve) => { lines.once('close', resolve); });
  lines.on('line', (line) => {
    if (traceFd !== undefined) writeSync(traceFd, line + '\n');
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      if (line.trim()) console.error(line);
      return;
    }
    if (typeof event === 'object' && event !== null) onEvent(event as Record<string, unknown>);
  });
  const { reason, code, signal, error, sleptMs } = await watched;
  await drained;
  if (traceFd !== undefined) closeSync(traceFd);
  if (error) return { launched: false, failure: (error as NodeJS.ErrnoException).code ?? error.message };
  const failure = reason === 'max' ? `timed out after ${after(maxMs!)}`
    : reason === 'idle' ? `stalled: no output for ${after(idleMs!)}`
      : reason === 'stopped' ? 'stopped'
        : code === 0 ? undefined : signal ?? `exit ${code}`;
  return { launched: true, failure, ...(sleptMs >= 1000 ? { sleptSeconds: Math.round(sleptMs / 1000) } : {}) };
}
