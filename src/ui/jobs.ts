/**
 * Commands started from the page: each is a `factory` process of its own, which goes on when the page or its server
 * stops. Runs use `--parallel`, so the checkout is never switched. Only what this server started can be stopped here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Context } from '../context.ts';
import { NTFY_TOKEN_ENV, NTFY_URL_ENV } from '../notify/send.ts';
import { ensureIgnored } from '../runner/ignore.ts';
import { CLI_PATH } from '../runner/reload.ts';
import { TIMES_ENV } from '../times.ts';

/** `run`, or the name of the command. */
export type JobKind = 'run' | 'draft' | 'import' | 'merge' | 'release' | 'gate' | 'verify' | 'verify-main';
type Job = { id: number; kind: JobKind; ids: string[]; epic?: string; command: string; startedAt: string; log: string; child: ChildProcess; stopping: boolean; again?: NodeJS.Timeout; exitCode?: number | null; error?: string };
export type JobView = { id: number; kind: JobKind; ids: string[]; epic?: string; command: string; startedAt: string; state: 'running' | 'stopping' | 'finished' | 'needs you' | 'budget reached' | 'stopped' | 'failed'; last: string | null };
export type RunRequest = { ids: string[]; parallel: number; budget?: number;
  /** For the queue: only epics whose name contains this, as `--epic` matches them. */
  epic?: string;
  /** For one ticket: options that choose its agent, as `agentArgs` makes them. */
  agent?: string[];
  wait?: boolean; retries?: number;
  /** Asks nothing and works in a worktree of its own, so it takes neither `--parallel` nor `--rerun`. */
  unattended?: boolean };

const KEEP_FINISHED = 20;

export const withoutRoot = (ctx: Context, text: string) => text.replaceAll(`${ctx.root}/`, '').replaceAll(ctx.root, '.');

function state({ exitCode, stopping, error }: Job): JobView['state'] {
  if (error) return 'failed';
  if (exitCode === undefined) return stopping ? 'stopping' : 'running';
  if (stopping) return 'stopped';
  return exitCode === 0 ? 'finished' : exitCode === 2 ? 'needs you' : exitCode === 3 ? 'budget reached' : 'failed';
}

export class Jobs {
  private jobs: Job[] = [];
  private next = 1;
  /** How long a command that may be tried again waits after each failure. */
  pauses: readonly number[] = [10_000, 60_000];
  /** Why nothing may be started just now, such as a factory being replaced on disk. */
  hold: () => string | undefined = () => undefined;

  start(ctx: Context, { ids, parallel, budget, epic, agent = [], wait, retries, unattended }: RunRequest): JobView {
    // Whoever presses Run on a stopped ticket has read why it stopped: the question a terminal would ask is answered.
    const args = ['run', ...ids, ...ids.length && !unattended ? ['--rerun'] : [], ...agent, ...epic === undefined ? [] : [`--epic=${epic}`],
      ...unattended ? ['--unattended'] : ['--parallel', String(parallel)], ...budget === undefined ? [] : ['--budget', String(budget)],
      ...retries === undefined ? [] : ['--retries', String(retries)], ...wait ? ['--wait'] : []];
    return this.spawn(ctx, { kind: 'run', args, ids, epic, words: [ctx.commands.run, ...args.slice(1)] });
  }

  /** Any other command, such as `['draft', 'A dark theme']`. While it goes, the tickets in `ids` are taken. */
  command(ctx: Context, kind: Exclude<JobKind, 'run'>, args: string[], ids: string[] = [], again = false): JobView {
    return this.spawn(ctx, { kind, args, ids, again, words: [ctx.commands.tickets, ...args] });
  }

  private spawn(ctx: Context, { kind, args, ids, epic, words, again }: { kind: JobKind; args: string[]; ids: string[]; epic?: string; words: string[]; again?: boolean }): JobView {
    const held = this.hold();
    if (held) throw new Error(held);
    const runs = join(ctx.root, ctx.config.paths.runs);
    ensureIgnored(ctx, runs);
    mkdirSync(join(runs, 'ui'), { recursive: true });
    const id = this.next++;
    const startedAt = new Date().toISOString();
    const log = join(runs, 'ui', `${startedAt.replace(/[:.]/g, '-')}-${id}.log`);
    // Its output goes to a file, not a pipe that would break when this server ends.
    const env: NodeJS.ProcessEnv = { ...ctx.env, NO_COLOR: '1', [TIMES_ENV]: 'iso' };
    delete env.FORCE_COLOR; // It would win over NO_COLOR.
    // The agents of a run have no use for the topic.
    delete env[NTFY_URL_ENV];
    delete env[NTFY_TOKEN_ENV];
    const launch = () => {
      const fd = openSync(log, 'a');
      const child = spawn(process.execPath, [...process.execArgv, CLI_PATH, ...args], {
        cwd: ctx.root, env, stdio: ['ignore', fd, fd], detached: true,
      });
      closeSync(fd);
      child.unref();
      return child;
    };
    const job: Job = { id, kind, ids, epic, command: [words[0], ...words.slice(1).map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))].join(' '), startedAt, log, child: launch(), stopping: false };
    const pauses = again ? [...this.pauses] : [];
    const follow = () => {
      job.child.once('error', (error) => { job.error = error.message; job.exitCode = 1; });
      job.child.once('exit', (code) => {
        const pause = code === 1 && !job.stopping ? pauses.shift() : undefined;
        if (pause === undefined) job.exitCode = code;
        else job.again = setTimeout(() => { job.again = undefined; job.child = launch(); follow(); }, pause).unref();
      });
    };
    follow();
    this.jobs.push(job);
    const finished = this.jobs.filter(({ exitCode }) => exitCode !== undefined);
    if (finished.length > KEEP_FINISHED) this.dismiss(finished[0]!.id);
    return this.view(ctx, job);
  }

  /** The runner stops its agents and keeps their work, as it does on Ctrl-C. */
  stop(id: number): boolean {
    const job = this.jobs.find((one) => one.id === id && one.exitCode === undefined);
    if (!job) return false;
    // A second interrupt would kill the agents outright.
    if (job.again) {
      clearTimeout(job.again);
      job.exitCode = null;
    } else if (!job.stopping) job.child.kill('SIGINT');
    job.stopping = true;
    return true;
  }

  dismiss(id: number): boolean {
    const job = this.jobs.find((one) => one.id === id && one.exitCode !== undefined);
    this.jobs = this.jobs.filter((one) => one !== job);
    return job !== undefined;
  }

  output(ctx: Context, id: number): string | undefined {
    const job = this.jobs.find((one) => one.id === id);
    if (!job) return undefined;
    const text = withoutRoot(ctx, stripVTControlCharacters(readFileSync(job.log, 'utf8'))).slice(-100_000);
    // With one ticket, its number in front of every line says nothing.
    return (job.ids.length === 1 ? text.split('\n').map((line) => (line.startsWith(`[${job.ids[0]}] `) ? line.slice(job.ids[0]!.length + 3) : line)).join('\n') : text) + (job.error ?? '');
  }

  list(ctx: Context): JobView[] {
    return this.jobs.map((job) => this.view(ctx, job));
  }

  running(): number {
    return this.jobs.filter(({ exitCode }) => exitCode === undefined).length;
  }

  private view(ctx: Context, job: Job): JobView {
    const { id, kind, ids, epic, command, startedAt } = job;
    const now = state(job);
    // While it works, each run's phase says more than its last line.
    const quiet = now === 'running' || now === 'stopping' || (now === 'finished' && kind === 'run');
    // Not the runner's closing pointer to a summary that is not on the page.
    const last = quiet ? null : this.output(ctx, id)!.trim().split('\n').findLast((line) => line.trim() && !line.includes('summary above')) ?? null;
    return { id, kind, ids, epic, command, startedAt, state: now, last };
  }
}
