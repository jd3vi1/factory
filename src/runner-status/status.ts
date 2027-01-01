/** What each run is doing, in `status.json` in its run folder, and the `factory status` view of it. */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeStep, type GateProgress } from '../gate/progress.ts';
import type { LiveQuestion } from '../providers/types.ts';

export type RunStatus = {
  ticket: string;
  provider: string;
  model: string;
  /** The process whose death means the run is over. */
  pid: number;
  startedAt: string;
  lastOutputAt: string;
  phase: string;
  /** What the agent is doing, in a few words. */
  activity?: string;
  /** The step the checks are at. */
  gate?: GateProgress;
  branch: string;
  worktree: string;
  /** The OpenCode session of a live run, by which its live view is opened. */
  live?: { session: string };
  /** Not started: another run's ticket works on the same file. */
  waits?: { id: string; path: string };
  /** What the agent is waiting to be told. */
  question?: LiveQuestion;
  /** Held until a usage limit resets, in epoch seconds. `handover`: another agent can take the ticket meanwhile. */
  limit?: { resetsAt: number; handover: boolean };
};

/** The phase of a run that ended with a question or an approval for a person. */
export const WAITING = 'waiting for you';

/** `finished` and `stopped` are how a run ended; `dead` is one whose process vanished while it was working. */
export type RunState = 'running' | 'finished' | 'stopped' | 'dead';

/** A finished run has nothing to resume. */
export type RunView = RunStatus & { alive: boolean; state: RunState; elapsedSeconds: number; quietSeconds: number; resume?: string };

export type ViewOptions = {
  now?: number;
  alive?: (pid: number) => boolean;
  /** How this project starts a run (`commands.run`). Default `factory run`. */
  runCommand?: string;
  /** The same for the other commands (`commands.tickets`). Default `factory`. */
  ticketsCommand?: string;
};

const FILE = 'status.json';

/** Written to a temporary file and renamed, so a reader never sees half of it. */
export function writeStatus(dir: string, status: RunStatus): void {
  mkdirSync(dir, { recursive: true });
  const temporary = join(dir, `${FILE}.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(temporary, join(dir, FILE));
}

const TEXT_FIELDS = ['ticket', 'provider', 'model', 'startedAt', 'lastOutputAt', 'phase', 'branch', 'worktree'] as const;

/** The status in `dir`; undefined when there is none or it cannot be understood. */
export function readStatus(dir: string): RunStatus | undefined {
  try {
    const status = JSON.parse(readFileSync(join(dir, FILE), 'utf8')) as RunStatus | null;
    const valid = status !== null && Number.isInteger(status.pid) && status.pid > 0 && TEXT_FIELDS.every((field) => typeof status[field] === 'string');
    return valid ? status : undefined;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/** Every run recorded in `runsDir` or one folder below it, newest first. */
export function readStatuses(runsDir: string): RunStatus[] {
  let folders: string[] = [];
  try {
    folders = readdirSync(runsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => join(runsDir, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return [runsDir, ...folders].flatMap((dir) => readStatus(dir) ?? []).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export function clearStatus(dir: string): void {
  rmSync(join(dir, FILE), { force: true });
}

/** A reused process id reads as alive; the quiet time shows that something is off. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The `--json` data. */
export function statusData(statuses: readonly RunStatus[], { now = Date.now(), alive = isAlive, runCommand = 'factory run' }: ViewOptions = {}): RunView[] {
  const since = (iso: string) => Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) || 0;
  const quote = (path: string) => (/^[\w./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);
  return statuses.map((status) => {
    const running = alive(status.pid);
    const state: RunState = status.phase === 'finished' ? 'finished' : status.phase === 'stopped' || status.phase === WAITING ? 'stopped' : running ? 'running' : 'dead';
    return {
      ...status,
      alive: running,
      state,
      elapsedSeconds: since(status.startedAt),
      quietSeconds: since(status.lastOutputAt),
      ...(state !== 'finished' && { resume: `${status.worktree ? `cd ${quote(status.worktree)} && ` : ''}${runCommand} ${status.ticket}` }),
    };
  });
}

function duration(total: number): string {
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  return minutes < 60 ? `${minutes}m ${String(total % 60).padStart(2, '0')}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** What a run asks, its choices, and how to answer. */
function asked(ticket: string, { text, options }: LiveQuestion, tickets = 'factory'): string[] {
  return [
    `  asks: ${text.trim().split('\n').join('\n        ')}`,
    ...(Array.isArray(options) ? options : []).map(({ label, description }) => `    - ${label}${description ? `: ${description}` : ''}`),
    `  answer: ${tickets} answer ${ticket} "<text>"`,
  ];
}

export function renderStatus(statuses: readonly RunStatus[], options: ViewOptions = {}): string {
  if (!statuses.length) return 'No runs recorded.';
  return statusData(statuses, options).map((run) => [
    `${run.ticket}  ${run.state === 'running' ? `alive · ${run.phase}` : run.state === 'dead' ? `dead · ${run.phase}` : run.phase === WAITING ? WAITING : run.state} · ${run.provider} ${run.model}`,
    `  elapsed ${duration(run.elapsedSeconds)} · quiet for ${duration(run.quietSeconds)} · branch ${run.branch}`,
    ...(run.state === 'running' && run.gate ? [`  now: ${describeStep(run.gate, options.now)}`] : []),
    ...(run.state === 'running' && run.question ? asked(run.ticket, run.question, options.ticketsCommand) : []),
    ...(run.state === 'running' && run.activity ? [`  now: ${run.activity}`] : []),
    ...(run.resume ? [`  resume: ${run.resume}`] : []),
  ].join('\n')).join('\n\n');
}
