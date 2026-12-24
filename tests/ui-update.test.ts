/** A newer factory, offered and installed by the board. npm is a script here. */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { uiCommand } from '../src/cli/ui.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { isLater, updateCommand, Updates, type UpdateView } from '../src/ui/update.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const disk = vi.hoisted(() => ({ file: '' }));
/** The version on disk is what the update command wrote to a file. */
vi.mock('../src/factory-version.ts', async () => {
  const { existsSync: exists, readFileSync: read } = await import('node:fs');
  return { factoryPackage: () => 'factory-example', factoryVersion: () => '1.9.0', newerOnDisk: () => (exists(disk.file) ? read(disk.file, 'utf8') : null) };
});

let repo: Repo;
let ui: Ui | undefined;
let restarts: number;
beforeEach(() => {
  repo = tempRepo({ remote: false, files: { '.gitignore': '.factory/\n' } });
  disk.file = join(repo.root, 'installed');
  restarts = 0;
});
afterEach(async () => {
  await ui?.close();
  ui = undefined;
  repo.done();
});

const asked = () => (existsSync(join(repo.root, 'asked')) ? readFileSync(join(repo.root, 'asked'), 'utf8').trim().split('\n') : []);
/** `latest` undefined: npm has no connection. */
function npm(latest: string | undefined) {
  const bin = join(repo.root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "$@" >> '${join(repo.root, 'asked')}'\n${latest === undefined ? 'echo offline >&2; exit 1' : `echo ${latest}`}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
}
async function serve(script: string | undefined) {
  const ctx = repo.context();
  ctx.env.PATH = `${join(repo.root, 'bin')}${delimiter}${ctx.env.PATH}`;
  const file = join(repo.root, 'install.mjs');
  if (script !== undefined) writeFileSync(file, `import { writeFileSync, existsSync } from 'node:fs';\nconst disk = ${JSON.stringify(disk.file)}, version = process.argv[2];\n${script}`);
  ui = await startUi(ctx, { port: 0, restart: () => { restarts++; }, updates: script === undefined ? undefined : new Updates(`'${process.execPath}' '${file}' {version}`) });
}
async function post(body: unknown) {
  const origin = `http://127.0.0.1:${ui!.port}`;
  const response = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui!.key! }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as { message?: string; error?: string } };
}
const today = async () => await (await fetch(`http://127.0.0.1:${ui!.port}/api/today`)).json() as { update?: UpdateView };
const update = async () => (await today()).update;

describe('versions and the command', () => {
  it('counts only later releases', () => {
    expect(isLater('1.10.0', '1.9.0')).toBe(true);
    expect(isLater('2.0.0', '1.9.9')).toBe(true);
    expect(isLater('1.0.0', '1.0.0-rc.1')).toBe(false);
    for (const one of ['1.9.0', '1.8.9', '0.99.99', '2.0.0-rc.1', '2.0', '', '2.0.0; ls']) expect(isLater(one, '1.9.0'), one).toBe(false);
  });

  it('puts the version in each word, and refuses a command without one', () => {
    expect(updateCommand("npm install 'a b@{version}' {version}")('1.2.3')).toEqual(['npm', 'install', 'a b@1.2.3', '1.2.3']);
    for (const line of ['', 'npm install factory', "npm '{version}"]) expect(() => updateCommand(line)).toThrow('with {version} in it');
  });

  it('is not for a read-only board', async () => {
    await expect(uiCommand(repo.context(), { 'read-only': true, update: 'a {version}' })).rejects.toThrow('--read-only');
  });
});

describe('ui update', () => {
  it('asks nothing and offers nothing without the option', async () => {
    npm('2.0.0');
    await serve(undefined);
    expect(await today()).not.toHaveProperty('update');
    for (const body of [{ action: 'update', version: '2.0.0' }, { action: 'update-look' }]) expect(await post(body)).toMatchObject({ status: 409, error: expect.stringContaining('--update') as string });
    expect(asked()).toEqual([]);
  });

  it('offers the newest version, installs it and restarts', async () => {
    npm('2.0.0');
    await serve('setTimeout(() => writeFileSync(disk, version), 700);');
    await expect.poll(update, { timeout: 10_000 }).toEqual({ latest: '2.0.0', state: 'waiting', said: null });
    expect(asked()).toEqual(['view factory-example version --prefer-online']);
    expect(await post({ action: 'update', version: '3.0.0' })).toMatchObject({ status: 409, error: expect.stringContaining('2.0.0 now') as string });
    expect(await post({ action: 'update', version: '2.0.0' })).toMatchObject({ status: 200 });
    expect(await update()).toMatchObject({ latest: '2.0.0', state: 'installing' });
    expect(await post({ action: 'update', version: '2.0.0' })).toMatchObject({ status: 409, error: expect.stringContaining('already') as string });
    expect((await update())!.startedAt).toMatch(/^\d{4}-/);
    // Nothing starts from files that are being replaced.
    expect(await post({ action: 'gate' })).toMatchObject({ status: 409, error: expect.stringContaining('being updated') as string });
    await expect.poll(() => restarts, { timeout: 10_000 }).toBe(1);
    expect(await update()).toEqual({ latest: null, state: 'waiting', said: null });
  });

  it('knows from the last update how long one takes, also when the board was replaced meanwhile', async () => {
    npm('2.0.0');
    const file = join(repo.dir, '.git/factory-update-time.json');
    // The board before this one began to install what now runs.
    writeFileSync(file, JSON.stringify({ version: '1.9.0', startedAt: new Date(Date.now() - 150_000).toISOString(), tookMs: 5 }));
    await serve('setTimeout(() => process.exit(1), 700);');
    await expect.poll(update, { timeout: 10_000 }).toEqual({ latest: '2.0.0', state: 'waiting', said: null });
    await post({ action: 'update', version: '2.0.0' });
    const { usualMs } = (await update())!;
    expect(usualMs).toBeGreaterThanOrEqual(150_000);
    expect(usualMs).toBeLessThan(170_000);
    // One that failed says nothing about the time.
    await expect.poll(async () => (await update())?.state, { timeout: 10_000 }).toBe('failed');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ tookMs: usualMs });
  });

  it('takes up what was installed otherwise once nothing runs', async () => {
    npm('1.9.0');
    await serve('');
    const running = vi.spyOn(ui!.jobs, 'running').mockReturnValue(1);
    writeFileSync(disk.file, '2.0.0');
    await new Promise((resolve) => setTimeout(resolve, 6000));
    expect(restarts).toBe(0);
    running.mockRestore();
    await expect.poll(() => restarts, { timeout: 10_000 }).toBe(1);
  }, 20_000);

  it('goes on as it was when the command fails, and says why', async () => {
    npm('2.0.0');
    await serve("if (!existsSync(disk + '.once')) { writeFileSync(disk + '.once', ''); console.error('T-001 is running'); process.exit(1); }");
    await expect.poll(update, { timeout: 10_000 }).toMatchObject({ latest: '2.0.0' });
    await post({ action: 'update', version: '2.0.0' });
    await expect.poll(update, { timeout: 10_000 }).toEqual({ latest: '2.0.0', state: 'failed', said: 'T-001 is running\nIt ended with exit code 1.' });
    // Ending well without the new version in place is no success either.
    await post({ action: 'update', version: '2.0.0' });
    await expect.poll(async () => (await update())?.said, { timeout: 10_000 }).toContain('still 1.9.0');
    expect(restarts).toBe(0);
    expect((await post({ action: 'gate' })).status).toBe(200);
    await expect.poll(() => ui!.jobs.running(), { timeout: 10_000 }).toBe(0);
  });

  it('waits for what runs', async () => {
    npm('2.0.0');
    await serve('');
    await expect.poll(update, { timeout: 10_000 }).toMatchObject({ latest: '2.0.0' });
    const running = vi.spyOn(ui!.jobs, 'running').mockReturnValue(1);
    expect(await post({ action: 'update', version: '2.0.0' })).toMatchObject({ status: 409, error: expect.stringContaining('still running') as string });
    running.mockRestore();
    expect(await update()).toMatchObject({ state: 'waiting' });
  });

  it('looks when asked, and says when npm cannot be reached', async () => {
    npm('1.9.0');
    await serve('');
    expect(await post({ action: 'update-look' })).toMatchObject({ status: 200, message: 'This is the newest factory.' });
    npm('1.10.0');
    expect(await post({ action: 'update-look' })).toMatchObject({ message: 'factory 1.10.0 is out.' });
    npm(undefined);
    expect(await post({ action: 'update-look' })).toMatchObject({ status: 409, error: expect.stringContaining('Could not ask npm') as string });
    // What was known stays.
    expect(await update()).toMatchObject({ latest: '1.10.0' });
  });
});
