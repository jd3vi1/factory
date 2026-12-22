/**
 * Lock files that keep separately started runners apart. They live under the repository's common Git directory,
 * so every worktree sees the same ones. A lock is created whole and atomically, names its owner, and is taken
 * over only when that process is gone (or its pid now belongs to another one).
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';

export type Owner = { pid: number; host: string; startedAt: string; token: string; processStart?: string };

export type Lock = { name: string; token: string; release: () => void };

/** What the system says of a process: undefined when `ps` cannot tell, `gone` for none or a zombie. */
function inspect(pid: number): { start: string } | 'gone' | undefined {
  try {
    const line = execFileSync('ps', ['-o', 'stat=,lstart=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
    const [state = '', ...start] = line.split(/\s+/);
    return state.startsWith('Z') || !start.length ? 'gone' : { start: start.join(' ') };
  } catch (error) {
    // `ps` exits 1 when there is no such process.
    return (error as { status?: number }).status === 1 ? 'gone' : undefined;
  }
}

let self: string | undefined;
const ownStart = () => {
  if (self === undefined) {
    const found = inspect(process.pid);
    self = typeof found === 'object' ? found.start : '';
  }
  return self || undefined;
};

/** Whether the process that wrote a lock is certainly gone. A lock from another computer is never judged. */
export function isStale(owner: Owner): boolean {
  if (owner.host !== hostname()) return false;
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPERM') return true;
  }
  const found = inspect(owner.pid);
  if (found === 'gone') return true;
  return found !== undefined && owner.processStart !== undefined && found.start !== owner.processStart;
}

const pathOf = (dir: string, name: string) => join(dir, `${name}.lock`);

function read(path: string): Owner | undefined {
  try {
    const owner = JSON.parse(readFileSync(path, 'utf8')) as Owner;
    return Number.isInteger(owner.pid) && typeof owner.token === 'string' ? owner : undefined;
  } catch {
    return undefined;
  }
}

/** Create `path` with its whole content at once; false when it exists. */
function create(path: string, owner: Owner): boolean {
  const temporary = `${path}.${owner.token}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(owner)}\n`);
  try {
    linkSync(temporary, path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(temporary, { force: true });
  }
}

const held = new Map<string, string>();
let hooked = false;

function mine(path: string, name: string, token: string): Lock {
  held.set(path, token);
  if (!hooked) {
    hooked = true;
    process.on('exit', () => { for (const [file, owned] of held) remove(file, owned); });
  }
  return {
    name, token,
    release: () => {
      held.delete(path);
      remove(path, token);
    },
  };
}

function remove(path: string, token: string): void {
  if (read(path)?.token === token) rmSync(path, { force: true });
}

const newOwner = (token: string = randomUUID()): Owner => ({
  pid: process.pid, host: hostname(), startedAt: new Date().toISOString(), token, processStart: ownStart(),
});

/** Take the lock, or say who holds it. */
export function tryLock(dir: string, name: string): Lock | { holder: Owner } {
  mkdirSync(dir, { recursive: true });
  const path = pathOf(dir, name);
  const owner = newOwner();
  for (let attempt = 0; attempt < 20; attempt++) {
    if (create(path, owner)) return mine(path, name, owner.token);
    const holder = read(path);
    if (!holder) continue; // Released between the two looks.
    if (!isStale(holder)) return { holder };
    // Only one process at a time may remove a dead owner's lock, so a fresh one is never removed by mistake.
    const guard = `${path}.takeover`;
    if (!create(guard, owner)) {
      const other = read(guard);
      if (other && isStale(other)) rmSync(guard, { force: true });
      continue;
    }
    try {
      const again = read(path);
      if (again && isStale(again)) rmSync(path, { force: true });
    } finally {
      rmSync(guard, { force: true });
    }
  }
  return { holder: read(path) ?? owner };
}

/**
 * A lock the parent process took for this one: the same token, now under this process's pid, so it holds even if
 * the parent dies. Releasing hands it back.
 */
export function adoptLock(dir: string, name: string, token: string): Lock | undefined {
  const path = pathOf(dir, name);
  const parent = read(path);
  if (parent?.token !== token) return undefined;
  const put = (owner: Owner) => {
    const temporary = `${path}.${token}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(owner)}\n`);
    renameSync(temporary, path);
  };
  put(newOwner(token));
  return { name, token, release: () => { if (read(path)?.token === token) put(parent); } };
}

/** The live owner of a lock, if it has one. */
export function lockHolder(dir: string, name: string): Owner | undefined {
  const owner = read(pathOf(dir, name));
  return owner && !isStale(owner) ? owner : undefined;
}

export const describeOwner = (owner: Owner) => `process ${owner.pid} on ${owner.host}, since ${owner.startedAt}`;
