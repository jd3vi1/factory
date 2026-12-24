/**
 * Whether npm has a newer factory than this board runs, and installing it with the command the board was started with.
 * Only a board started with `--update` does either. The command is an option, not a setting: a setting is in the
 * project, where an agent could change what this computer installs.
 */
import { execFile, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Context } from '../context.ts';
import { factoryPackage, factoryVersion, newerOnDisk } from '../factory-version.ts';
import { splitWords } from './settings.ts';

const LOOK_MS = 60 * 60_000;
const ASK_MS = 30_000;
/** An image built anew takes minutes. */
const INSTALL_MS = 20 * 60_000;
const KEEP_OUTPUT = 2000;

export type UpdateView = { latest: string | null; state: 'waiting' | 'installing' | 'failed'; said: string | null;
  /** While it installs: since when, and how long the last one took until the board was back. */
  startedAt?: string; usualMs?: number };

const RELEASE = /^\d+\.\d+\.\d+$/;
/** Whether `one` is a later release than `other`. Anything but three numbers is not a release. */
export function isLater(one: string, other: string): boolean {
  if (!RELEASE.test(one)) return false;
  const [a, b] = [one, other].map((version) => version.split(/[.-]/).slice(0, 3).map(Number)) as [number[], number[]];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at !== -1 && a[at]! > b[at]!;
}

/** The words of `--update`, each `{version}` in place. */
export function updateCommand(line: string): (version: string) => string[] {
  let words: string[] = [];
  try {
    words = splitWords(line);
  } catch { /* Refused below. */ }
  if (!words.length || !line.includes('{version}')) {
    throw new Error(`--update takes the command that installs a version, with {version} in it, not "${line}". For example: --update 'npm install --global ${factoryPackage()}@{version}'`);
  }
  return (version) => words.map((word) => word.replaceAll('{version}', version));
}

/** How long an update takes, from the press until the new board is up. In the Git folder: the board that began one is gone when it ends. */
type Timing = { version?: string; startedAt?: string; tookMs?: number };
const timingFile = (ctx: Context) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), 'factory-update-time.json');
function readTiming(ctx: Context): Timing {
  try {
    return JSON.parse(readFileSync(timingFile(ctx), 'utf8')) as Timing;
  } catch {
    return {};
  }
}
function writeTiming(ctx: Context, timing: Timing): void {
  try {
    writeFileSync(timingFile(ctx), JSON.stringify(timing));
  } catch { /* Only the estimate is lost. */ }
}

/** npm knows which registry this computer uses. */
const askNpm = (ctx: Context) => new Promise<string>((resolve, reject) => {
  execFile('npm', ['view', factoryPackage(), 'version', '--prefer-online'], { cwd: ctx.root, env: ctx.env, timeout: ASK_MS }, (error, stdout) => {
    if (error) reject(new Error(`Could not ask npm for the newest version: ${error.message.trim().split('\n').at(-1)}`));
    else resolve(stdout.trim());
  });
});

export class Updates {
  private latest: string | null = null;
  private state: UpdateView['state'] = 'waiting';
  private said: string | null = null;
  private timer: NodeJS.Timeout | undefined;
  private timing: Timing = {};
  private readonly command: (version: string) => string[];

  constructor(line: string) {
    this.command = updateCommand(line);
  }

  watch(ctx: Context): void {
    const { version, startedAt, tookMs } = readTiming(ctx);
    const took = version === factoryVersion() && startedAt ? Date.now() - Date.parse(startedAt) : undefined;
    // One that never ended, and was finished by hand much later, says nothing.
    this.timing = { tookMs: took !== undefined && took > 0 && took < INSTALL_MS ? took : tookMs };
    if (startedAt) writeTiming(ctx, this.timing);
    // Without a connection it is asked again next time.
    const look = () => void this.look(ctx).catch(() => {});
    look();
    this.timer = setInterval(look, LOOK_MS);
    this.timer.unref();
  }

  close(): void {
    clearInterval(this.timer);
  }

  /** The newer version, or null when this is the newest. */
  async look(ctx: Context): Promise<string | null> {
    const found = await askNpm(ctx);
    if (this.state === 'installing') return this.latest;
    const newer = isLater(found, newerOnDisk() ?? factoryVersion()) ? found : null;
    if (newer !== this.latest) [this.state, this.said] = ['waiting', null];
    return this.latest = newer;
  }

  view(): UpdateView {
    const { latest, state, said, timing: { startedAt, tookMs } } = this;
    return { latest, state, said, ...state === 'installing' && startedAt && { startedAt, ...tookMs && { usualMs: tookMs } } };
  }

  /** `installed` is called when the command succeeded and the new version is on disk. */
  start(ctx: Context, version: string, installed: () => void): void {
    const [program, ...args] = this.command(version);
    this.timing = { version, startedAt: new Date().toISOString(), tookMs: this.timing.tookMs };
    writeTiming(ctx, this.timing);
    let output = '';
    const child = spawn(program!, args, { cwd: ctx.root, env: { ...ctx.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: INSTALL_MS });
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text: string) => { output = (output + text).slice(-KEEP_OUTPUT); });
    [this.state, this.said] = ['installing', null];
    const failed = (why: string) => {
      this.timing = { tookMs: this.timing.tookMs };
      writeTiming(ctx, this.timing);
      [this.state, this.said] = ['failed', `${stripVTControlCharacters(output).trim()}\n${why}`.trim()];
      ctx.log(`Updating to factory ${version} did not work. ${this.said}`);
    };
    child.once('error', (error) => failed(`${program} could not be started: ${error.message}`));
    child.once('close', (code, signal) => {
      if (this.state !== 'installing') return;
      if (code !== 0) return failed(`It ended with ${signal ?? `exit code ${code}`}.`);
      if (newerOnDisk() !== version) return failed(`The command ended well, but the factory this board runs is still ${newerOnDisk() ?? factoryVersion()}. Check that it installs to where this board was started from.`);
      [this.latest, this.state] = [null, 'waiting'];
      try {
        installed();
      } catch (error) {
        // It is installed: the page says so, with a button to restart.
        ctx.log((error as Error).message);
      }
    });
  }
}
