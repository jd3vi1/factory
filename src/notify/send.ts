/** Tell a person who is not looking: an ntfy topic (https://ntfy.sh) named in the environment, a command of the project's, or both. */
import { execFile } from 'node:child_process';
import type { Context } from '../context.ts';

/** In the environment, not the config: whoever knows a topic can read it and write to it. */
export const NTFY_URL_ENV = 'FACTORY_NTFY_URL';
export const NTFY_TOKEN_ENV = 'FACTORY_NTFY_TOKEN';

/** What a notice can be about, as `notify.on` names it. */
export const KINDS = ['limit', 'review', 'checks', 'question', 'stopped', 'waiting', 'created', 'started', 'finished', 'moved'] as const;
export type Kind = (typeof KINDS)[number];

/** Left out, only the limit notices: nothing new is sent unless asked. */
export function wanted(ctx: Context): ReadonlySet<Kind> {
  const { on } = ctx.config.notify as { on?: unknown };
  return new Set(Array.isArray(on) ? KINDS.filter((kind) => on.includes(kind)) : ['limit']);
}

export type Notice = {
  event: 'limit-reached' | 'limit-reset' | 'test' | 'review' | 'checks-failed' | 'question' | 'run-stopped' | 'run-waiting' | 'ticket-created' | 'ticket-started' | 'ticket-finished' | 'ticket-moved';
  title: string;
  message: string;
  agent?: string;
  /** The ticket it is about, and the status that one has. */
  ticket?: string;
  status?: string;
  /** In epoch seconds, null when unknown. */
  resetsAt?: number | null;
};

const TIMEOUT_MS = 15_000;
const TAGS = {
  'limit-reached': 'hourglass_flowing_sand', 'limit-reset': 'white_check_mark', test: 'bell',
  review: 'eyes', 'checks-failed': 'x', question: 'question', 'run-stopped': 'warning', 'run-waiting': 'hourglass_flowing_sand',
  'ticket-created': 'memo', 'ticket-started': 'hammer', 'ticket-finished': 'tada', 'ticket-moved': 'arrow_right',
};

async function ntfy(url: string, token: string | undefined, { event, title, message }: Notice): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', body: message, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Title: title, Tags: TAGS[event], ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
  } catch {
    // Its own message can hold the address.
    throw new Error(`ntfy could not be reached. Check ${NTFY_URL_ENV}: the full address of a topic, such as https://ntfy.sh/<topic>.`);
  }
  if (!response.ok) throw new Error(`ntfy answered ${response.status}. Check ${NTFY_URL_ENV}${response.status === 401 || response.status === 403 ? ` and ${NTFY_TOKEN_ENV}` : ''}.`);
}

function command(ctx: Context, [file, ...args]: string[], { event, title, message, agent = '', ticket = '', status = '', resetsAt }: Notice): Promise<void> {
  const env = { ...ctx.env, FACTORY_EVENT: event, FACTORY_EVENT_TITLE: title, FACTORY_EVENT_MESSAGE: message, FACTORY_EVENT_AGENT: agent, FACTORY_EVENT_TICKET: ticket, FACTORY_EVENT_STATUS: status, FACTORY_EVENT_RESETS_AT: resetsAt ? String(resetsAt) : '' };
  return new Promise((resolve, reject) => {
    const child = execFile(file!, args, { cwd: ctx.root, env, timeout: TIMEOUT_MS }, (error) => {
      if (error) reject(new Error(`The "notify.run" command (${file}) failed${typeof error.code === 'number' ? ` with status ${error.code}` : `: ${error.killed ? 'it took too long' : error.code}`}. Try it with: ${ctx.commands.tickets} notify`));
      else resolve();
    });
    child.stdin?.on('error', () => {}).end();
  });
}

function channels(ctx: Context): ((notice: Notice) => Promise<void>)[] {
  const { [NTFY_URL_ENV]: url, [NTFY_TOKEN_ENV]: token } = ctx.env;
  const { run } = ctx.config.notify;
  return [...(url ? [(notice: Notice) => ntfy(url, token, notice)] : []), ...(run ? [(notice: Notice) => command(ctx, run, notice)] : [])];
}

export const notifies = (ctx: Context): boolean => channels(ctx).length > 0;

/** Send it every way that is set up. `sent` when one worked, so that a broken one does not repeat it on the other. */
export async function send(ctx: Context, notice: Notice): Promise<{ sent: boolean; errors: string[] }> {
  const results = await Promise.allSettled(channels(ctx).map((channel) => channel(notice)));
  return {
    sent: results.some(({ status }) => status === 'fulfilled'),
    errors: results.flatMap((result) => (result.status === 'rejected' ? [(result.reason as Error).message] : [])),
  };
}

/** A test notice, sent the way real ones go. */
export async function sendTest(ctx: Context): Promise<boolean> {
  if (!notifies(ctx)) throw new Error(`Notices are off. Set ${NTFY_URL_ENV} to the address of your ntfy topic, or "notify": { "run": ["<command>"] } in factory.config.json, then run ${ctx.commands.tickets} notify again.`);
  const { sent, errors } = await send(ctx, { event: 'test', title: 'Factory notices work', message: 'You will hear when an agent runs out of usage and when it can work again.' });
  if (errors.length) throw new Error(errors.join('\n'));
  return Boolean(sent);
}
