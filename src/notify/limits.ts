/** Notices when an agent runs out of usage and when it can work again. `factory ui` watches while it is up. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Context } from '../context.ts';
import { recordedLimits, resetTime } from '../runner/limits.ts';
import { SHARED, type Agents, type AgentView } from '../usage/agents.ts';
import { send, wanted, type Notice } from './send.ts';

const EVERY_MS = 5 * 60_000;
/** Past a reset, for the agent's own service to have noticed. */
const AFTER_RESET_MS = 20_000;

/** What is out, by agent and the models a limit is for: `claude`, `claude opus`. */
export type Seen = Record<string, { since: string; resetsAt: number | null }>;

const scopeOf = (window: string) => (SHARED.includes(window) ? '' : window.replace(/^(5h|weekly) /, ''));

function until(resetsAt: number, now: number): string {
  const minutes = Math.max(1, Math.round((resetsAt * 1000 - now) / 60_000));
  const [days, hours] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24];
  const parts = days ? [`${days}d`, hours && `${hours}h`] : [hours && `${hours}h`, minutes % 60 && `${minutes % 60}m`];
  return `in ${parts.filter(Boolean).join(' ')} (${resetTime(resetsAt)})`;
}

type Change = { key: string; notice?: Notice; next: Seen[string] | undefined };

/** What changed since `seen`: the notices to send, each with what to remember once it is sent. */
export function limitChanges(seen: Seen, agents: AgentView[], stopAt: number, now = Date.now()): Change[] {
  const full = Math.min(stopAt, 100);
  return agents.flatMap(({ id, name, from, capturedAt, windows }) => {
    const known = Object.keys(seen).filter((key) => key === id || key.startsWith(`${id} `));
    const scopes = new Set([...windows.map((window) => scopeOf(window.name)), ...known.map((key) => key.slice(id.length + 1))]);
    return [...scopes].flatMap((scope): Change[] => {
      const key = scope ? `${id} ${scope}` : id;
      const who = scope ? `${name} (${scope})` : name;
      const own = windows.filter((window) => scopeOf(window.name) === scope);
      const out = own.filter(({ usedPercent }) => usedPercent >= full);
      const before = seen[key];
      if (out.length) {
        // With several windows full, the last to reset is the one that counts.
        const resetsAt = out.some((window) => window.resetsAt === null) ? null : Math.max(...out.map((window) => window.resetsAt!));
        const next = { since: before?.since ?? new Date(now).toISOString(), resetsAt };
        if (before) return before.resetsAt === resetsAt ? [] : [{ key, next }];
        const most = Math.max(...out.map(({ usedPercent }) => usedPercent));
        const which = out.map((window) => (window.name === 'limit' ? 'usage limit' : `${window.name} limit`)).join(' and ');
        return [{ key, next, notice: {
          event: 'limit-reached', agent: id, resetsAt, title: `${who} is ${most >= 100 ? 'out' : 'nearly out'} of usage`,
          message: `The ${which} ${out.length > 1 ? 'are at up to' : 'is at'} ${Math.floor(most)}%, so its tickets wait. ${resetsAt === null ? 'It did not say when it resets.' : `It resets ${until(resetsAt, now)}.`}`,
        } }];
      }
      if (!before) return [];
      // No answer is no news: only a reading newer than the limit, or its reset time, says it is over.
      const answered = own.length > 0 && (from === 'live' || (capturedAt !== null && capturedAt > before.since));
      if (!answered && !(before.resetsAt !== null && before.resetsAt * 1000 <= now)) return [];
      return [{ key, next: undefined, notice: { event: 'limit-reset', agent: id, resetsAt: null, title: `${who} can work again`, message: 'Its usage limit has reset. Tickets left for it can be run.' } }];
    });
  });
}

/** In Git's own folder, next to the readings, so that a restart neither repeats a notice nor forgets one. */
const file = (ctx: Context) => join(resolve(ctx.root, ctx.git('rev-parse', '--git-common-dir')), 'factory-notified.json');

function load(ctx: Context): Seen {
  try {
    return JSON.parse(readFileSync(file(ctx), 'utf8')) as Seen;
  } catch {
    return {};
  }
}

/** A limit that a run was stopped by stands until its reset, whatever the agent's meters say. */
function withHits(ctx: Context, agent: AgentView, now: number): AgentView {
  const hits = agent.from !== 'live' ? [] : recordedLimits(ctx, agent.id)?.windows.filter(({ name, resetsAt }) => name === 'limit' && resetsAt !== null && resetsAt * 1000 > now) ?? [];
  return hits.length ? { ...agent, windows: [...agent.windows, ...hits] } : agent;
}

/** One look. Returns what is out now; a notice that could not be sent is tried again on the next one. */
export async function checkLimits(ctx: Context, agents: Agents): Promise<Seen> {
  const views = await agents.read(ctx, true);
  const now = Date.now();
  const seen = load(ctx);
  const changes = limitChanges(seen, views.map((agent) => withHits(ctx, agent, now)), ctx.config.agents.limits.stopAt, now);
  for (const { key, notice, next } of changes) {
    const { sent, errors } = notice ? await send(ctx, notice) : { sent: true, errors: [] };
    for (const error of errors) ctx.log(`Notice not sent: ${error}`);
    if (!sent) continue;
    if (next) seen[key] = next;
    else delete seen[key];
    writeFileSync(file(ctx), JSON.stringify(seen));
  }
  return seen;
}

/** Look now, every five minutes, and just after a known reset. Returns how to stop. */
export function watchLimits(context: () => Context, agents: Agents): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const look = async () => {
    let wait = EVERY_MS;
    const ctx = context();
    try {
      const out = wanted(ctx).has('limit') ? await checkLimits(ctx, agents) : {};
      const resets = Object.values(out).flatMap(({ resetsAt }) => (resetsAt === null ? [] : [resetsAt * 1000 + AFTER_RESET_MS - Date.now()]));
      wait = Math.max(AFTER_RESET_MS, Math.min(EVERY_MS, ...resets));
    } catch (error) {
      ctx.log(`Usage limits were not checked: ${(error as Error).message}`);
    }
    if (!stopped) timer = setTimeout(() => void look(), wait).unref();
  };
  void look();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
