/**
 * The HTTP side of `factory ui`, on 127.0.0.1, reading the project anew for every request. Looking needs only the
 * address. Changing something needs the key printed with it, which other sites and other users of this computer
 * do not have: an action can start an agent that has a shell.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Context } from '../context.ts';
import { fill } from '../init/templates.ts';
import { perform, Refused } from './actions.ts';
import { Agents } from './agents.ts';
import { Jobs, withoutRoot } from './jobs.ts';
import { uiBoard, uiChanges, uiDiff, uiState } from './state.ts';

const DEFAULT_PORT = 4747;

const BODY_LIMIT = 200_000;

export type Ui = { url: string; port: number; key: string | undefined; jobs: Jobs; close: () => Promise<void> };
/** `key` is undefined for a read-only board. */
type Site = { ctx: Context; port: number; key: string | undefined; jobs: Jobs; agents: Agents };

const listen = (server: Server, port: number) => new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => {
    server.off('error', reject);
    resolve();
  });
});

function send(response: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...headers,
  });
  response.end(body);
}

const json = (response: ServerResponse, status: number, data: unknown) => send(response, status, 'application/json', JSON.stringify(data));

function page(response: ServerResponse): void {
  // A new nonce each time: only the page's own style and script run.
  const nonce = randomBytes(16).toString('base64');
  const html = fill(readFileSync(new URL('../../templates/ui.html', import.meta.url), 'utf8'), { nonce });
  send(response, 200, 'text/html', html, {
    'Content-Security-Policy': `default-src 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Read to the end even when it is too long: stopping early closes the connection, and the answer is lost with it.
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= BODY_LIMIT) chunks.push(chunk);
  }
  if (size > BODY_LIMIT) throw new Refused('That is too long.', 413);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Refused('Expected JSON.', 400);
  }
}

function sameKey(given: unknown, key: string): boolean {
  const [a, b] = [Buffer.from(String(given ?? '')), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Why this request may not change anything, or undefined. */
function denied({ ctx, key }: Site, { headers }: IncomingMessage): Refused | undefined {
  if (key === undefined) return new Refused(`This board is read-only. Start it without --read-only to make changes: ${ctx.commands.tickets} ui`, 403);
  // A browser names the page a POST comes from; only this one may.
  if (headers.origin !== `http://${headers.host}`) return new Refused('Changes are accepted from this page only.', 403);
  if (!/^application\/json\b/.test(headers['content-type'] ?? '')) return new Refused('Expected JSON.', 415);
  if (!sameKey(headers['x-factory-key'], key)) return new Refused(`This page has no key, or an old one. Open the address that ${ctx.commands.tickets} ui printed.`, 403);
  return undefined;
}

async function act(site: Site, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { ctx, jobs } = site;
  const no = denied(site, request);
  if (no) throw no;
  const body = await readBody(request);
  // From here to the answer nothing else runs, so what is checked is what is changed.
  json(response, 200, perform(ctx, jobs, uiBoard(ctx, jobs.list(ctx)), body));
}

async function look({ ctx, key, jobs, agents }: Site, path: string, query: URLSearchParams, response: ServerResponse): Promise<void> {
  const id = query.get('id') ?? '';
  const orMissing = (data: unknown, error: string) => (data === undefined ? json(response, 404, { error }) : json(response, 200, data));
  if (path === '/') page(response);
  else if (path === '/api/state') json(response, 200, uiState(ctx, jobs.list(ctx), key === undefined));
  else if (path === '/api/agents') json(response, 200, await agents.read(ctx, query.has('fresh')));
  else if (path === '/api/changes') orMissing(uiChanges(ctx, id), `No such ticket. List them with ${ctx.commands.tickets} list.`);
  else if (path === '/api/diff') orMissing(uiDiff(ctx, id, query.get('branch') ?? '', query.get('path') ?? ''), 'That file is not among the changes any more.');
  else if (path === '/api/output') {
    const text = jobs.output(ctx, Number(id));
    orMissing(text === undefined ? undefined : { text }, 'That run is no longer listed.');
  } else json(response, 404, { error: 'Nothing here.' });
}

async function handle(site: Site, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { ctx, port } = site;
  // Another site's name pointed at 127.0.0.1 (DNS rebinding) arrives with that name as Host.
  const host = request.headers.host?.toLowerCase();
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return json(response, 403, { error: `Open http://127.0.0.1:${port}/ instead.` });
  const [path = '/', query] = (request.url ?? '/').split('?');
  const acting = path === '/api/action';
  const method = acting ? 'POST' : 'GET';
  if (request.method !== method) return send(response, 405, 'text/plain', `${method} only.\n`, { Allow: method });
  try {
    if (acting) await act(site, request, response);
    else await look(site, path, new URLSearchParams(query), response);
  } catch (error) {
    const message = withoutRoot(ctx, (error as Error).message);
    if (error instanceof Refused) return json(response, error.status, { error: message });
    // An action's own error says what to do. Reading fails on a ticket file caught half-edited: the next poll tries again.
    json(response, acting ? 409 : 500, { error: acting ? message : `${message}\nFix it, then check with: ${ctx.commands.tickets} doctor` });
  }
}

/** `port` is binding: taken means failure. Without it, `preferred` or else any free one. */
export async function startUi(ctx: Context, { port, preferred = DEFAULT_PORT, readOnly = false }: { port?: number; preferred?: number; readOnly?: boolean } = {}): Promise<Ui> {
  const site: Site = { ctx, port: 0, key: readOnly ? undefined : randomBytes(24).toString('base64url'), jobs: new Jobs(), agents: new Agents() };
  const server = createServer((request, response) => void handle(site, request, response));
  try {
    await listen(server, port ?? preferred);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    if (port !== undefined) throw new Error(`Port ${port} is taken. Choose another with ${ctx.commands.tickets} ui --port <n>, or run ${ctx.commands.tickets} ui to take a free one.`, { cause: error });
    await listen(server, 0);
  }
  site.port = (server.address() as AddressInfo).port;
  const { port: bound, key, jobs } = site;
  return {
    // After the #, so a browser keeps the key to itself: it is in no request line and no Referer.
    url: `http://127.0.0.1:${bound}/${key ? `#key=${key}` : ''}`,
    port: bound,
    key,
    jobs,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
