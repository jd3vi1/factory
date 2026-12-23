/** How far the checks are: which step of how many, and a share of the time they usually take, from earlier runs' records. */
import type { Context } from '../context.ts';
import type { GateStep } from '../config/schema.ts';
import { loadTickets } from '../tickets/store.ts';
import { duration } from '../times.ts';

export type GateProgress = {
  step: string;
  /** Counted from 1. */
  index: number;
  of: number;
  startedAt: string;
  /** What this step usually takes, the steps before it, and all of them, in seconds; only when every step is known. */
  usual?: { step: number; before: number; all: number };
};

const RECENT = 5;
const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Seconds by step name: the median of the last runs in which the step passed. */
export function usualSeconds(ctx: Context): Map<string, number> {
  const seen = new Map<string, number[]>();
  try {
    const attempts = loadTickets(ctx).flatMap(({ agentUsage }) => agentUsage ?? []).filter(({ gateSteps }) => gateSteps?.length)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    for (const { gateSteps, gateFailure } of attempts) {
      // A step that failed stopped early.
      for (const { name, seconds } of gateFailure ? gateSteps!.slice(0, -1) : gateSteps!) {
        const times = seen.get(name) ?? [];
        if (times.length < RECENT) seen.set(name, [...times, seconds]);
      }
    }
  } catch { /* Only an estimate: a ticket that cannot be read is reported elsewhere. */ }
  return new Map([...seen].map(([name, times]) => [name, median(times)]));
}

/** Tells where each step stands. A step the gate does not have under this name and command has no history. */
export function progressOf(ctx: Context, steps: readonly GateStep[]): (index: number) => GateProgress {
  const known = usualSeconds(ctx);
  const own = new Map(ctx.config.gate.map(({ name, run }) => [name, JSON.stringify(run)]));
  const seconds = steps.map(({ name, run }) => (own.get(name) === JSON.stringify(run) ? known.get(name) : undefined));
  const complete = seconds.every((one) => one !== undefined) ? seconds as number[] : undefined;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  return (index) => ({
    step: steps[index]!.name, index: index + 1, of: steps.length, startedAt: new Date().toISOString(),
    ...complete && sum(complete) > 0 && { usual: { step: complete[index]!, before: sum(complete.slice(0, index)), all: sum(complete) } },
  });
}

/** An estimate in percent, never 100 before the end; undefined without earlier runs to go by. */
export function percentDone({ usual, startedAt }: GateProgress, now = Date.now()): number | undefined {
  if (!usual) return undefined;
  const elapsed = Math.max(0, (now - Date.parse(startedAt)) / 1000);
  return Math.min(99, Math.round(100 * (usual.before + Math.min(elapsed, usual.step * 0.95)) / usual.all));
}

export function describeStep(progress: GateProgress, now?: number): string {
  const { step, index, of, usual } = progress;
  const percent = percentDone(progress, now);
  const about = [usual && usual.step >= 1 && `usually ${duration(usual.step)}`, of > 1 && percent && `about ${percent}% done`].filter(Boolean).join(', ');
  return `${of > 1 ? `${index} of ${of}: ` : ''}${step}…${about && ` (${about})`}`;
}
