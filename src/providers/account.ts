/** Account usage as the CLIs report it themselves, outside any run and without a model request. */
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { windowName, type LimitSnapshot, type LimitWindow } from '../usage/usage.ts';
import { resolveCommand } from './process.ts';

/** What the command prints; undefined when it is missing, fails or takes too long. */
function ask(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const found = resolveCommand(command, env);
  if (!found) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    // Away from the project, whose hooks and settings have no part in this.
    const child = execFile(found, args, { cwd: tmpdir(), env, encoding: 'utf8', timeout: 30_000 }, (error, stdout) => resolve(error ? undefined : stdout));
    child.stdin?.on('error', () => {}).end();
  });
}

const parseJson = (text: string | undefined): unknown => {
  try {
    return JSON.parse(text ?? '');
  } catch {
    return undefined;
  }
};

const snapshot = (windows: LimitWindow[], now: number): LimitSnapshot | undefined =>
  windows.length ? { capturedAt: new Date(now).toISOString(), windows } : undefined;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Wall-clock time in a zone, as if it were UTC. */
function wallClock(time: number, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(time).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute);
}

/** `Dec 23 at 4:50pm (Asia/Kolkata)` or `4:50pm (Asia/Kolkata)`, as the next such time in epoch seconds. */
export function parseReset(text: string, now = Date.now()): number | null {
  const found = /(?:([A-Z][a-z]{2})[a-z]* (\d{1,2})(?:,? at)? )?(\d{1,2})(?::(\d{2}))?\s?(am|pm) \(([\w/+-]+)\)/.exec(text);
  if (!found) return null;
  const [, month, day, hour, minute = '0', half, zone] = found;
  try {
    const here = new Date(wallClock(now, zone!));
    const hours = Number(hour) % 12 + (half === 'pm' ? 12 : 0);
    const at = (year: number, m: number, d: number) => {
      const wall = Date.UTC(year, m, d, hours, Number(minute));
      return wall - (wallClock(wall, zone!) - wall);
    };
    const [y, m] = [here.getUTCFullYear(), month ? MONTHS.indexOf(month.toLowerCase()) : here.getUTCMonth()];
    if (m < 0) return null;
    let time = at(y, m, month ? Number(day) : here.getUTCDate());
    // A time without a date is today's or tomorrow's; a date long past is next year's.
    if (!month && time < now) time = at(y, m, here.getUTCDate() + 1);
    if (month && time < now - 180 * 86_400_000) time = at(y + 1, m, Number(day));
    return Math.round(time / 1000);
  } catch {
    return null; // A zone this computer does not know.
  }
}

/** The lines of Claude Code's `/usage` that name a window. */
export function parseClaudeUsage(text: string, now = Date.now()): LimitSnapshot | undefined {
  const windows = [...text.matchAll(/^Current (session|week)(?: \(([^)]+)\))?: (\d+(?:\.\d+)?)% used(.*)$/gm)].map(([, span, scope, used, rest]): LimitWindow => {
    const minutes = span === 'session' ? 300 : 10_080;
    const model = scope && scope !== 'all models' ? ` ${scope.toLowerCase().replace(/ only$/, '')}` : '';
    return { name: windowName(minutes, '') + model, minutes, usedPercent: Number(used), resetsAt: parseReset(rest!, now) };
  });
  return snapshot(windows, now);
}

export async function readClaudeUsage(env?: NodeJS.ProcessEnv): Promise<LimitSnapshot | undefined> {
  const args = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', ''];
  const answer = z.object({ result: z.string() }).safeParse(parseJson(await ask('claude', args, env)));
  return answer.success ? parseClaudeUsage(answer.data.result) : undefined;
}

const agySchema = z.object({ command: z.object({ data: z.object({ groups: z.array(z.object({
  name: z.string(),
  buckets: z.array(z.object({ window: z.string(), remaining_fraction: z.number().min(0).max(1), reset_time: z.string().optional() })),
})) }) }) });

export function parseAgyUsage(value: unknown, now = Date.now()): LimitSnapshot | undefined {
  const parsed = agySchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { groups } = parsed.data.command.data;
  return snapshot(groups.flatMap(({ name, buckets }) => buckets.map((bucket): LimitWindow => {
    const reset = Date.parse(bucket.reset_time ?? '');
    return {
      // Models of a group share its limit; the group matters only when there are several.
      name: bucket.window + (groups.length > 1 ? ` ${name.toLowerCase().replace(/ models$/, '')}` : ''),
      minutes: bucket.window === 'weekly' ? 10_080 : bucket.window === '5h' ? 300 : null,
      usedPercent: Math.round((1 - bucket.remaining_fraction) * 1000) / 10,
      resetsAt: Number.isNaN(reset) ? null : Math.round(reset / 1000),
    };
  })), now);
}

export const readAgyUsage = async (env?: NodeJS.ProcessEnv) => parseAgyUsage(parseJson(await ask('agy', ['usage', '--json'], env)));
