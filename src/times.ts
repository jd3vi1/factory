/**
 * Times as a person reads them: local, and without the date when it is today. What the board shows is written for the
 * reader's browser instead (`TIMES_ENV=iso`): the board may run on a server in another time zone.
 */
export const TIMES_ENV = 'FACTORY_TIMES';

const two = (n: number) => String(n).padStart(2, '0');
const forBrowser = (env: NodeJS.ProcessEnv) => env[TIMES_ENV] === 'iso';

export function localTime(at: Date, now = new Date()): string {
  const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === now.toDateString() ? time : `${at.getDate()} ${at.toLocaleString('en', { month: 'short' })} ${time}`;
}

/** What a line of a run starts with. */
export const stamp = (at = new Date(), env: NodeJS.ProcessEnv = process.env) =>
  forBrowser(env) ? at.toISOString().replace(/\.\d+Z$/, 'Z') : `${two(at.getHours())}:${two(at.getMinutes())}`;

/** Turns `2026-01-04 12:15 UTC`, as records keep it, into local time. Output for programs is left alone. */
export function humanTimes(line: string, env: NodeJS.ProcessEnv = process.env, now = new Date()): string {
  if (forBrowser(env) || /^\s*(\{|\[\s*[[{"\]\n])/.test(line)) return line;
  return line.replace(/\b(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC\b/g, (all, day: string, time: string) => {
    const at = new Date(`${day}T${time}Z`);
    return Number.isNaN(at.getTime()) ? all : localTime(at, now);
  });
}

export function duration(seconds: number): string {
  if (seconds < 59.5) return `${Math.round(seconds)}s`;
  const whole = Math.round(seconds), minutes = Math.floor(whole / 60), rest = whole % 60;
  return minutes < 60 ? `${minutes}m${rest ? ` ${rest}s` : ''}` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
