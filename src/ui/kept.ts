/**
 * Work asked for in the simple view, by someone who cannot read why it did not start. Whatever stands in the way, the
 * board tries again by itself until an agent is at work, and tells whoever looks after it. Kept in a file, so that a
 * board that starts again, such as after an update, still knows.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Context } from '../context.ts';
import { notifies, send, type Notice } from '../notify/send.ts';
import { stopAsked } from '../runner/stop.ts';
import { ticketFiles, ticketFilesOf } from '../tickets/store.ts';
import type { Ticket } from '../tickets/schema.ts';
import type { State } from './views.ts';

const LOOK_MS = 2_000;
/** After each failure; the last one goes on. Nothing was spent, so trying costs next to nothing. */
const PAUSES_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** Some things pass by themselves, such as another run holding a lock: a person hears of what did not. */
const TELL_AFTER = 2;
const WHY_LINES = 12;

type Kept = { id: string; file: string; since: string; tries: number; next: number; why: string | null; told: boolean; job?: number };
export type KeptView = { id: string; since: string; tries: number; why: string | null; told: boolean };

export class KeptRuns {
  private readonly ctx: () => Context;
  private readonly start: (id: string) => number;
  private readonly state: () => State;
  private readonly output: (job: number) => string;
  private readonly pauses: readonly number[];
  private timer: NodeJS.Timeout | undefined;
  private all: Kept[];

  /** `start` starts the run and returns its job, or throws why it cannot. */
  constructor({ ctx, start, state, output, pauses = PAUSES_MS }: { ctx: () => Context; start: (id: string) => number; state: () => State; output: (job: number) => string; pauses?: readonly number[] }) {
    [this.ctx, this.start, this.state, this.output, this.pauses] = [ctx, start, state, output, pauses];
    this.all = this.load();
    this.plan();
  }

  /** Start it now, and see to it that it starts. */
  add({ id, file }: Ticket): void {
    const one: Kept = { id, file, since: new Date().toISOString(), tries: 0, next: 0, why: null, told: false };
    this.all = [...this.all.filter((other) => other.file !== file), one];
    this.attempt(one);
    this.save();
    this.plan();
  }

  drop(id: string): boolean {
    const before = this.all.length;
    this.all = this.all.filter((one) => one.id !== id);
    this.save();
    return this.all.length < before;
  }

  /** Those that could not start yet. */
  view(): KeptView[] {
    return this.all.filter(({ tries }) => tries > 0).map(({ id, since, tries, why, told }) => ({ id, since, tries, why, told }));
  }

  close(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private attempt(one: Kept): void {
    try {
      one.job = this.start(one.id);
    } catch (error) {
      this.failed(one, (error as Error).message);
    }
  }

  private failed(one: Kept, why: string | null): void {
    one.job = undefined;
    one.why = why;
    one.next = Date.now() + this.pauses[Math.min(one.tries, this.pauses.length - 1)]!;
    one.tries++;
  }

  private async look(): Promise<void> {
    const ctx = this.ctx();
    const state = this.state();
    for (const one of [...this.all]) {
      const job = one.job === undefined ? undefined : state.jobs.find(({ id }) => id === one.job);
      if (job?.state === 'running' || job?.state === 'stopping') continue;
      const id = this.idNow(ctx, one);
      // Gone, begun, waiting for a person, or stopped by one: it is told where such tickets are told.
      if (id === undefined || job?.state === 'finished' || job?.state === 'stopped' || stopAsked(ctx, id, one.since) || begun(state, id, one.since)) {
        this.all = this.all.filter((other) => other !== one);
        continue;
      }
      one.id = id;
      if (job) {
        // An error can be several lines, such as a list of files.
        this.failed(one, this.output(job.id).trim().split('\n').slice(-WHY_LINES).join('\n') || job.last);
        continue;
      }
      if (Date.now() < one.next) continue;
      this.attempt(one);
    }
    this.save();
    for (const one of this.all) if (one.tries >= TELL_AFTER && !one.told) await this.tell(ctx, one);
  }

  /** Its number can have changed since, when another ticket had it too. Never another ticket's: that one would be built instead. */
  private idNow(ctx: Context, { id, file }: Kept): string | undefined {
    const files = ticketFiles(ctx);
    if (files.includes(file)) return id;
    const tail = file.slice(id.length), same = files.filter((name) => name.endsWith(tail) && /^\d+$/.test(name.slice(id.search(/\d/), -tail.length)));
    if (same.length !== 1) return undefined;
    const found = same[0]!.slice(0, -tail.length);
    const one = this.all.find((other) => other.file === file);
    if (one) one.file = same[0]!;
    return ticketFilesOf(ctx, found).length === 1 ? found : undefined;
  }

  private async tell(ctx: Context, one: Kept): Promise<void> {
    // The simple view says nothing of the reason, so this does not wait for "stopped" to be among the kinds.
    if (!notifies(ctx) || !ctx.config.notify.on.length) return;
    const notice: Notice = { event: 'run-stopped', title: `${one.id}: could not start`, message: 'It is tried again by itself. Open the board, Detailed, Runs, to see what is in the way.' };
    const { sent, errors } = await send(ctx, notice);
    for (const error of errors) ctx.log(`Notice not sent: ${error}`);
    if (sent) {
      one.told = true;
      this.save();
    }
  }

  private plan(): void {
    if (this.timer || !this.all.length) return;
    // A look reads the whole board, so not every two seconds for something that is tried again in an hour.
    const soon = this.all.some(({ job }) => job !== undefined) ? 0 : Math.min(...this.all.map(({ next }) => next)) - Date.now();
    this.timer = setTimeout(() => {
      void this.look().catch((error: unknown) => this.ctx().log(`Could not look after waiting tickets: ${(error as Error).message}`)).finally(() => {
        if (!this.timer) return;
        this.timer = undefined;
        this.plan();
      });
    }, Math.max(Math.min(LOOK_MS, ...this.pauses), Math.min(soon, 30_000))).unref();
  }

  private path(): string {
    const ctx = this.ctx();
    return join(ctx.root, ctx.config.paths.runs, 'ui', 'kept.json');
  }

  private load(): Kept[] {
    try {
      const kept = JSON.parse(readFileSync(this.path(), 'utf8')) as Kept[];
      // The jobs of the board before this one are not known here.
      return kept.map((one) => ({ ...one, job: undefined }));
    } catch {
      return [];
    }
  }

  private save(): void {
    mkdirSync(dirname(this.path()), { recursive: true });
    writeFileSync(this.path(), JSON.stringify(this.all));
  }
}

/** Whether an agent has been at work since, or the ticket can no longer be run as it is. Never tried again then: that would spend twice. */
function begun(state: State, id: string, since: string): boolean {
  const ticket = state.tickets.find((one) => one.id === id);
  return !ticket || ticket.live !== null || !ticket.can.includes('run') || (ticket.lastAt !== null && ticket.lastAt >= since)
    || state.runs.some((run) => run.ticket === id && (run.state === 'running' || run.startedAt >= since));
}
