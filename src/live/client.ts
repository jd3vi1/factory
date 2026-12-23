/** The few parts of OpenCode's HTTP API the live route uses. */
import { spawn } from 'node:child_process';

export type Endpoint = { url: string; password: string };

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, body: string, path: string) {
    super(`OpenCode answered ${status} to ${path}: ${body.slice(0, 300)}`);
    this.status = status;
  }
}

export type Fault = { type: string; message: string };
export type Content = { type: string; text?: string };
export type Field = { key: string; type: string; title?: string; description?: string; options?: { value: string; label: string; description?: string }[] };
export type Form = { id: string; sessionID: string; title: string; metadata?: { kind?: string }; fields: Field[]; state?: { status: string } };
export type Permission = { id: string; sessionID: string; metadata?: { required?: boolean } };

/** The fields read from an event's data; which are there depends on the event's type. */
export type EventData = {
  sessionID?: string; assistantMessageID?: string; id?: string; name?: string; text?: string; ordinal?: number; input?: unknown;
  content?: Content[]; metadata?: Record<string, unknown>; executed?: boolean; native?: unknown; error?: Fault; reason?: string; attempt?: number; at?: number;
  snapshot?: string; finish?: string; cost?: number; tokens?: unknown; form?: Form;
};

export type ServerEvent = { id: string; type: string; created?: number; data: EventData };

const authorization = ({ password }: Endpoint) => `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;

/** Sends one request and returns the JSON of the answer, or null for an empty one. */
export async function call<T = null>(at: Endpoint, method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  const response = await fetch(`${at.url}${path}`, {
    method,
    headers: { authorization: authorization(at), ...body !== undefined && { 'content-type': 'application/json' } },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  if (!response.ok) throw new ApiError(response.status, text, path);
  return (text ? JSON.parse(text) : null) as T;
}

/** Heartbeats come every 15 seconds, so a stream this quiet is a dead one. */
const SILENT_MS = 45_000;

/**
 * Subscribes to every event. Resolves once the server says the stream is open, so nothing sent after it is missed;
 * `done` settles when the stream ends, for whatever reason.
 */
export async function subscribe(at: Endpoint, onEvent: (event: ServerEvent) => void, signal: AbortSignal): Promise<{ done: Promise<void> }> {
  const silent = new AbortController();
  let timer = setTimeout(() => silent.abort(), SILENT_MS);
  const response = await fetch(`${at.url}/api/event`, { headers: { authorization: authorization(at) }, signal: AbortSignal.any([signal, silent.signal]) });
  if (!response.ok || !response.body) {
    clearTimeout(timer);
    throw new ApiError(response.status, await response.text(), '/api/event');
  }
  const reader = response.body.getReader();
  let opened!: () => void;
  const open = new Promise<void>((resolve) => { opened = resolve; });
  const done = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done: ended, value } = await reader.read();
        if (ended) return;
        clearTimeout(timer);
        timer = setTimeout(() => silent.abort(), SILENT_MS);
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const event = JSON.parse(line.slice(5)) as ServerEvent;
          if (event.type === 'server.connected') opened();
          else onEvent(event);
        }
      }
    } catch {
      // A server that died and a stream we closed look alike here: the caller finds out which.
    } finally {
      clearTimeout(timer);
    }
  })();
  await Promise.race([open, done.then(() => { throw new Error('OpenCode closed the event stream before it began'); })]);
  return { done };
}

/** Sends a request from a process of its own, for a caller that a signal is about to end. The password stays off its command line. */
export function callDetached(at: Endpoint, method: string, path: string): void {
  const script = 'fetch(process.env.AT, { method: process.env.METHOD, headers: { authorization: process.env.AUTH }, signal: AbortSignal.timeout(10000) }).catch(() => {})';
  spawn(process.execPath, ['-e', script], {
    detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, AT: `${at.url}${path}`, METHOD: method, AUTH: authorization(at) },
  }).on('error', () => {}).unref();
}
