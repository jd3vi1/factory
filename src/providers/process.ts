import { spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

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

/** How long a timed-out CLI gets to exit after SIGTERM before it is killed outright. */
const KILL_GRACE_MS = 30_000;

/**
 * Run a CLI that prints one JSON event a line on stdout. Non-JSON lines are echoed to stderr.
 * Resolves once the process has closed. With `trace`, every stdout line is also saved to that file.
 */
export async function runJsonLines(
  command: string,
  args: string[],
  cwd: string,
  onEvent: (event: Record<string, unknown>) => void,
  trace?: string,
  timeoutMs?: number,
): Promise<{ launched: boolean; failure?: string }> {
  const found = resolveCommand(command);
  if (!found) return { launched: false, failure: `${command} CLI not found (ENOENT). Install it, put it on the PATH, or set ${command.toUpperCase()}_BIN=/path/to/${command}` };
  if (!existsSync(cwd)) return { launched: false, failure: `working directory ${cwd} is missing (ENOENT)` };
  const child = spawn(found, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
  let failure: string | undefined;
  let launched = false;
  const exit = new Promise<void>((resolve) => {
    child.once('spawn', () => { launched = true; });
    child.once('error', (error) => {
      failure = (error as NodeJS.ErrnoException).code ?? error.message;
      resolve();
    });
    child.once('close', (code, signal) => {
      if (code !== 0) failure ??= signal ?? `exit ${code}`;
      resolve();
    });
  });
  let hardKill: NodeJS.Timeout | undefined;
  const timer = timeoutMs ? setTimeout(() => {
    failure ??= `timed out after ${Math.round(timeoutMs / 60_000)} min`;
    child.kill();
    // A CLI that ignores SIGTERM would hold the runner forever.
    hardKill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, KILL_GRACE_MS);
  }, timeoutMs) : undefined;
  if (trace) mkdirSync(dirname(trace), { recursive: true });
  const traceFd = trace ? openSync(trace, 'w') : undefined;
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (traceFd !== undefined) writeSync(traceFd, line + '\n');
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        if (line.trim()) console.error(line);
        continue;
      }
      if (typeof event === 'object' && event !== null) onEvent(event as Record<string, unknown>);
    }
  } finally {
    if (traceFd !== undefined) closeSync(traceFd);
  }
  await exit;
  clearTimeout(timer);
  clearTimeout(hardKill);
  return { launched, failure };
}
