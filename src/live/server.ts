/** The project's OpenCode server: one per project, on this computer only, and outliving the board as runs do. */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { tryLock } from '../lock/lock.ts';
import { resolveCommand } from '../providers/process.ts';
import { isAlive } from '../runner-status/status.ts';
import { call } from './client.ts';

export type LiveServer = { url: string; password: string; pid: number; startedAt: string };
export type ServerOptions = { gitDir: string; root: string; port?: number; env?: NodeJS.ProcessEnv };

export const DEFAULT_PORT = 4799;
const LOCK = 'factory-live';
const START_MS = 60_000;
const recordFile = (gitDir: string) => join(gitDir, 'factory-live.json');
export const logFile = (gitDir: string) => join(gitDir, 'factory-live.log');

/** Stopping would end these sessions. */
export class ServerBusy extends Error {
  constructor(running: number) {
    super(`${running} session${running === 1 ? ' is' : 's are'} running on the live view server.`);
  }
}

function readRecord(gitDir: string): LiveServer | undefined {
  try {
    const record = JSON.parse(readFileSync(recordFile(gitDir), 'utf8')) as LiveServer;
    return typeof record.url === 'string' && typeof record.password === 'string' && Number.isInteger(record.pid) ? record : undefined;
  } catch {
    return undefined;
  }
}

function writeRecord(gitDir: string, record: LiveServer): void {
  const temporary = `${recordFile(gitDir)}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, recordFile(gitDir));
}

/** Ours: it takes our password and is the process we recorded. */
async function answers(server: Pick<LiveServer, 'url' | 'password'>): Promise<number | undefined> {
  try {
    return (await call<{ pid: number }>(server, 'GET', '/api/info', undefined, 5_000)).pid;
  } catch {
    return undefined;
  }
}

/** The recorded server when it answers. */
export async function findServer({ gitDir }: Pick<ServerOptions, 'gitDir'>): Promise<LiveServer | undefined> {
  const record = readRecord(gitDir);
  if (!record) return undefined;
  // A busy computer can miss one look, and a second server beside a live one would split the runs.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (await answers(record) === record.pid) return record;
    if (!isAlive(record.pid)) return undefined;
  }
  return undefined;
}

/**
 * The server's environment: the user's own, so their logins work, without what belongs to one run. Factory's settings
 * come in it, from `opencodeEnv`.
 */
export function serverEnv(env: NodeJS.ProcessEnv, password: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('FACTORY_') && name !== 'OPENCODE_SERVER_PASSWORD'));
  return { ...kept, OPENCODE_PASSWORD: password, OPENCODE_DISABLE_AUTOUPDATE: '1' };
}

const taken = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ port, host: '127.0.0.1' });
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

async function start({ gitDir, root, env = process.env }: ServerOptions, command: string, port: number): Promise<LiveServer | undefined> {
  const password = randomBytes(32).toString('base64url');
  const url = `http://127.0.0.1:${port}`;
  const log = openSync(logFile(gitDir), 'a', 0o600);
  // Detached: it goes on when this run ends, and a Ctrl-C here does not reach it.
  const child = spawn(command, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
    cwd: root, env: serverEnv(env, password), detached: true, stdio: ['ignore', log, log],
  });
  closeSync(log);
  child.unref();
  let ended = false;
  child.once('exit', () => { ended = true; });
  child.once('error', () => { ended = true; });
  for (const until = Date.now() + START_MS; !ended && Date.now() < until; await sleep(100)) {
    // The server's own pid: `opencode` may be a wrapper around it.
    const pid = await answers({ url, password });
    if (pid === undefined) continue;
    const record = { url, password, pid, startedAt: new Date().toISOString() };
    writeRecord(gitDir, record);
    return record;
  }
  if (!ended && child.pid !== undefined) child.kill('SIGKILL');
  return undefined;
}

async function locked<T>(gitDir: string, work: () => Promise<T>): Promise<T> {
  const until = Date.now() + 2 * START_MS;
  for (;;) {
    const lock = tryLock(gitDir, LOCK);
    if ('release' in lock) {
      try {
        return await work();
      } finally {
        lock.release();
      }
    }
    if (Date.now() > until) throw new Error(`Process ${lock.holder.pid} has been starting the OpenCode server for too long. Stop it (kill ${lock.holder.pid}), then try again.`);
    await sleep(100);
  }
}

/** The server that is up, started when there is none. Safe to call from several runs at once. */
export async function ensureServer(options: ServerOptions): Promise<LiveServer> {
  const { gitDir, env = process.env } = options;
  const up = await findServer(options);
  if (up) return up;
  mkdirSync(gitDir, { recursive: true });
  return locked(gitDir, async () => {
    const started = await findServer(options);
    if (started) return started;
    const command = resolveCommand('opencode', env);
    if (!command) throw new Error('opencode CLI not found (ENOENT). Install it, put it on the PATH, or set OPENCODE_BIN=/path/to/opencode');
    const wanted = options.port ?? DEFAULT_PORT;
    const server = (await taken(wanted) ? undefined : await start(options, command, wanted))
      ?? await start(options, command, await freePort());
    if (!server) throw new Error(`The OpenCode server did not start. Its log says why: ${logFile(gitDir)}`);
    return server;
  });
}

/** The ids of the sessions whose agent is running now. */
export async function activeSessions(server: LiveServer): Promise<string[]> {
  return Object.keys((await call<{ data: object }>(server, 'GET', '/api/session/active')).data);
}

/**
 * Stops the recorded server; false when none of ours is up. A process that does not answer with our password is never
 * signalled. With sessions running it throws `ServerBusy`, unless forced.
 */
export async function stopServer({ gitDir, force }: Pick<ServerOptions, 'gitDir'> & { force?: boolean }): Promise<boolean> {
  if (!readRecord(gitDir)) return false;
  return locked(gitDir, async () => {
    const server = await findServer({ gitDir });
    if (!server) {
      rmSync(recordFile(gitDir), { force: true });
      return false;
    }
    const running = await activeSessions(server);
    if (running.length) {
      if (!force) throw new ServerBusy(running.length);
      // Interrupted first, so that their runs end instead of bringing the server back.
      await Promise.all(running.map((id) => call(server, 'POST', `/api/session/${id}/interrupt`).catch(() => {})));
      await sleep(2_000);
    }
    process.kill(server.pid, 'SIGTERM');
    for (const until = Date.now() + 5_000; isAlive(server.pid) && Date.now() < until;) await sleep(50);
    if (isAlive(server.pid)) process.kill(server.pid, 'SIGKILL');
    rmSync(recordFile(gitDir), { force: true });
    return true;
  });
}
