/**
 * The HTTP side of `factory ui`, on 127.0.0.1, reading the project anew for every request. Looking needs only the
 * address. Changing something needs the key printed with it, which other sites and other users of this computer
 * do not have: an action can start an agent that has a shell. With `allowHost` a proxy may pass on requests from
 * elsewhere, and then looking needs the key too.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { CONFIG_FILE } from '../config/defaults.ts';
import { loadConfig } from '../config/load.ts';
import { createContext, type Context } from '../context.ts';
import { factoryVersion, newerOnDisk } from '../factory-version.ts';
import { prepared } from '../git/prepared.ts';
import { fill } from '../init/templates.ts';
import { watchEvents } from '../notify/events.ts';
import { watchLimits } from '../notify/limits.ts';
import { notifies } from '../notify/send.ts';
import { perform, start, Refused } from './actions.ts';
import { Agents } from '../usage/agents.ts';
import { appFile, iconPath } from './app.ts';
import { packing, readAssets, type Assets } from './assets.ts';
import * as commands from './commands.ts';
import type { Host } from './host.ts';
import { Files } from './files.ts';
import { keptKey } from './key.ts';
import * as live from './live.ts';
import { Jobs, withoutRoot } from './jobs.ts';
import { KeptRuns } from './kept.ts';
import * as setup from './setup.ts';
import { changesOf, diffOf } from '../state/changes.ts';
import { projectName, uiBoard, uiState } from '../state/state.ts';
import type { Updates } from './update.ts';
import { Lists, today, type State, row, whole } from './views.ts';

const DEFAULT_PORT = 4747;

const BODY_LIMIT = 200_000;

export type Ui = { url: string; port: number; key: string | undefined; jobs: Jobs; close: () => Promise<void> };
/** `key` is undefined for a read-only board on this computer. `allowHost` is the name a proxy serves the board under. */
type Site = { ctx: Context; port: number; key: string | undefined; readOnly: boolean; allowHost: string | undefined; jobs: Jobs; kept?: KeptRuns; agents: Agents; files: Files; assets: Assets; lists: Lists; seen?: { at: number; state: State }; looking?: Promise<State>; changes: number; configAt: number; restart?: () => void; updates?: Updates };

const listen = (server: Server, port: number) => new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => {
    server.off('error', reject);
    resolve();
  });
});

function send(response: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...headers,
  });
  response.end(body);
}

const json = (response: ServerResponse, status: number, data: unknown) => send(response, status, 'application/json; charset=utf-8', JSON.stringify(data));

/** Requests that come together read the project once. Short enough that nobody sees the difference. */
const SAME_LOOK_MS = 700;
const IDLE_MS = 5_000;

const fresh = ({ seen }: Site) => (seen && Date.now() - seen.at <= SAME_LOOK_MS ? seen.state : undefined);
const stateOf = (site: Site, ctx: Context) => uiState(ctx, site.jobs.list(site.ctx), site.readOnly, site.updates?.view());

function stateNow(site: Site): State {
  return fresh(site) ?? (site.seen = { at: Date.now(), state: stateOf(site, site.ctx) }).state;
}

/** Something changed: what was seen, or is being looked at, is not used again. */
function forget(site: Site): void {
  site.seen = site.looking = undefined;
  site.changes++;
}

/** The same with Git asked ahead, so other requests are answered meanwhile. Those that come together share the look. */
async function stateSoon(site: Site): Promise<State> {
  return fresh(site) ?? (site.looking ??= (async () => {
    const at = Date.now(), { changes } = site;
    try {
      const state = stateOf(site, await prepared(site.ctx));
      if (changes === site.changes && !(site.seen && site.seen.at > at)) site.seen = { at, state };
      return state;
    } finally {
      if (changes === site.changes) site.looking = undefined;
    }
  })());
}

/** Settings changed since the start, on the board or by hand, count from the next request. Broken ones are not taken. */
function refresh(site: Site): void {
  const file = join(site.ctx.root, CONFIG_FILE);
  try {
    const at = statSync(file).mtimeMs;
    if (at === site.configAt) return;
    site.ctx = { ...createContext(site.ctx.root, loadConfig(site.ctx.root), site.ctx.env), log: site.ctx.log };
    site.configAt = at;
    forget(site);
  } catch {
    // The doctor's part of the page says what is wrong with it.
  }
}

/** The page asks every few seconds, often from a phone: an answer it already has is not sent again, and a new one is packed. */
function answer(site: Site, request: IncomingMessage, response: ServerResponse, data: unknown): void {
  const { headers } = request;
  const body = JSON.stringify(data);
  const mark = createHash('sha256').update(body).digest('base64url').slice(0, 22);
  // They have the key, so the next page they load may carry the project's name.
  if (!knowsName(site, request)) response.setHeader('Set-Cookie', `${appCookie(site)}=${appPass(site)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${headers.host?.toLowerCase() === site.allowHost ? '; Secure' : ''}`);
  if (headers['x-factory-have'] === mark) return send(response, 204, 'application/json; charset=utf-8', '');
  const packed = packing(headers['accept-encoding']);
  send(response, 200, 'application/json; charset=utf-8', packed === 'br' ? brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }) : packed ? gzipSync(body) : body, { 'X-Factory-State': mark, ...packed && { 'Content-Encoding': packed } });
}

const escaped = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);

/** A phone names an installed app after the page as it was sent, so the name is in it from the start for those who may know it. */
function page(site: Site, request: IncomingMessage, response: ServerResponse): void {
  // Only the page's own files run: not `self`, which would take in a ticket's files at /files/.
  const own = `${originOf(site, request.headers.host!.toLowerCase())}/ui/`;
  const project = knowsName(site, request) ? projectName(site.ctx) : undefined;
  const html = fill(site.assets.html, {
    mark: site.assets.mark, app: escaped(project ?? 'Factory'), title: escaped(project === undefined ? 'Board' : `${project} board`),
    manifest: project === undefined ? '/manifest.webmanifest' : manifestPath(site), icon: iconPath(project), tab: iconPath(project, '-small'),
  });
  const packed = packing(request.headers['accept-encoding']) && 'gzip';
  send(response, 200, 'text/html; charset=utf-8', packed ? gzipSync(html) : html, {
    ...packed && { 'Content-Encoding': packed },
    'Content-Security-Policy': `default-src 'none'; connect-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; media-src 'self'; frame-src 'self'; font-src 'self'; style-src ${own}; script-src ${own}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  });
}

/**
 * A ticket's file. A mock-up is a page with scripts an agent may have written, on this board's own address: `sandbox`
 * without allow-same-origin gives it an origin of its own, so it can reach neither the key nor the answers here, and
 * the rest keeps it to files of the same ticket.
 */
function ticketFile(site: Site, address: string, host: string, response: ServerResponse): void {
  const { ctx, files, allowHost } = site;
  let [own, pass] = [address, ''];
  if (allowHost) {
    [pass = '', own] = [address.split('/')[0], address.slice(address.indexOf('/') + 1)];
    if (!sameKey(pass, filePass(site, own.split('/')[0]!))) return json(response, 401, { error: 'Open this file from the board.' });
    pass += '/';
  }
  const file = files.serve(ctx, own);
  if (!file) return json(response, 404, { error: 'That file is not listed on the ticket, or is gone.' });
  const from = `${originOf(site, host)}/files/${pass}${own.split('/')[0]}/`;
  send(response, 200, file.type, file.body, {
    'Content-Security-Policy': file.page
      ? `sandbox allow-scripts; default-src ${from} data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`
      : "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
    'Referrer-Policy': 'no-referrer',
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

/** The proxy is where HTTPS ends, so a browser only ever knows its name with https. */
const originOf = ({ allowHost }: Site, host: string) => `${host === allowHost ? 'https' : 'http'}://${host}`;

/**
 * An image or a frame cannot send the key, and a mock-up's scripts can read their own address. So with `allowHost`
 * a file's address holds a pass made from the key that opens this one ticket's files and nothing else.
 */
const filePass = ({ key }: Site, id: string) => createHmac('sha256', key!).update(`files of ${id}`).digest('base64url');

/** Opens the app's description with the project's name, and nothing else. */
const appPass = ({ key }: Site) => createHmac('sha256', key!).update('app').digest('base64url');

const manifestPath = (site: Site) => `/manifest.webmanifest${site.allowHost ? `?pass=${appPass(site)}` : ''}`;

/** Cookies are shared between the ports of a name, and so between the boards of several projects. */
const appCookie = ({ port }: Site) => `factory-app-${port}`;

/** The cookie holds the pass for the name, never the key: it opens nothing else. */
const knowsName = (site: Site, { headers }: IncomingMessage) => !site.allowHost
  || (headers.cookie ?? '').split(/;\s*/).some((one) => sameKey(one, `${appCookie(site)}=${appPass(site)}`));

const noKey = (ctx: Context) => new Refused(`This page has no key, or an old one. Open the address that ${ctx.commands.tickets} ui printed.`, 401);

/** Why this request may not change anything, or undefined. */
function denied(site: Site, { headers }: IncomingMessage): Refused | undefined {
  const { ctx, key, readOnly } = site;
  if (readOnly || key === undefined) return new Refused(`This board is read-only. Start it without --read-only to make changes: ${ctx.commands.tickets} ui`, 403);
  // A browser names the page a POST comes from; only this one may.
  if (headers.origin !== originOf(site, headers.host!.toLowerCase())) return new Refused('Changes are accepted from this page only.', 403);
  if (!/^application\/json\b/.test(headers['content-type'] ?? '')) return new Refused('Expected JSON.', 415);
  if (!sameKey(headers['x-factory-key'], key)) return new Refused(noKey(ctx).message, 403);
  return undefined;
}

async function act(site: Site, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { ctx, jobs } = site;
  const no = denied(site, request);
  if (no) throw no;
  const body = await readBody(request);
  const name = String((body as { action?: unknown } | null)?.action);
  const more = [commands, setup, live].find(({ actions }) => Object.hasOwn(actions, name));
  try {
    // For the page's plain changes nothing else runs from here to the answer, so what is checked is what is changed.
    json(response, 200, more ? await more.perform(host(site), body) : perform(ctx, jobs, uiBoard(ctx, jobs.list(ctx)), body, site.kept));
  } finally {
    forget(site);
  }
}

/** What the parts of the page beyond tickets work with. */
const host = (site: Site): Host => ({ ctx: site.ctx, jobs: site.jobs, state: () => stateNow(site), restart: site.restart, updates: site.updates, allowHost: site.allowHost });

/** A page's own file. Its address changes with its content, so a browser never asks for it again. */
function asset({ assets }: Site, address: string, { headers }: IncomingMessage, response: ServerResponse): void {
  const [mark, name = ''] = address.split('/');
  const file = mark === assets.mark ? assets.files.get(name) : undefined;
  if (!file) return json(response, 404, { error: 'This page is older than the board. Reload it.' });
  const coding = packing(headers['accept-encoding']), packed = coding && file[coding] ? coding : undefined;
  send(response, 200, file.type, packed ? file[packed]! : file.body, { 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding', ...packed && { 'Content-Encoding': packed } });
}

const withPass = (found: ReturnType<Files['list']>, pass: string) =>
  found && { ...found, files: found.files.map((file) => ({ ...file, url: file.url && file.url.replace('/files/', `/files/${pass}/`) })) };

async function look(site: Site, path: string, query: URLSearchParams, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const { ctx, allowHost, jobs, agents, files } = site;
  const id = query.get('id') ?? '';
  const orMissing = (data: unknown, error: string) => (data === undefined ? json(response, 404, { error }) : json(response, 200, data));
  const named = !allowHost || sameKey(query.get('pass'), appPass(site));
  const app = appFile(path, Number(query.get('color')), named ? projectName(ctx) : undefined, site.assets);
  const say = (data: unknown) => answer(site, request, response, data);
  const more = [commands, setup].find(({ reads }) => Object.hasOwn(reads, path));
  if (path === '/') page(site, request, response);
  else if (app) send(response, 200, app.type, app.body, app.policy ? { 'Content-Security-Policy': app.policy } : {});
  else if (path.startsWith('/ui/')) asset(site, path.slice('/ui/'.length), request, response);
  else if (path === '/api/today') say({ ...today(await stateSoon(site)), kept: (site.kept?.view() ?? []).map((one) => ({ ...one, why: one.why && withoutRoot(ctx, one.why) })) });
  else if (path === '/api/tickets') {
    const state = await stateSoon(site);
    say(site.lists.answer(state.tickets.map((ticket) => row(state, ticket)), query.get('have')));
  } else if (path === '/api/ticket') {
    const state = await stateSoon(site), ticket = state.tickets.find((one) => one.id === id);
    if (ticket) say(whole(state, ticket));
    else orMissing(undefined, `No such ticket. List them with ${ctx.commands.tickets} list.`);
  } else if (path === '/api/state') say({ ...await stateSoon(site), app: { manifest: manifestPath(site), icon: iconPath(projectName(ctx)) } });
  else if (more) say(await more.reads[path]!(host(site), query));
  else if (path === '/api/agents') json(response, 200, await agents.read(ctx, query.has('fresh')));
  else if (path === '/api/changes') orMissing(changesOf(ctx, id), `No such ticket. List them with ${ctx.commands.tickets} list.`);
  else if (path === '/api/files') orMissing(allowHost ? withPass(files.list(ctx, id), filePass(site, id)) : files.list(ctx, id), `No such ticket. List them with ${ctx.commands.tickets} list.`);
  else if (path === '/api/diff') orMissing(diffOf(ctx, id, query.get('branch') ?? '', query.get('path') ?? ''), 'That file is not among the changes any more.');
  else if (path === '/api/output') {
    const text = jobs.output(ctx, Number(id));
    if (text === undefined) orMissing(undefined, 'That run is no longer listed.');
    else say({ text });
  } else json(response, 404, { error: 'Nothing here.' });
}

async function handle(site: Site, request: IncomingMessage, response: ServerResponse): Promise<void> {
  refresh(site);
  const { ctx, port, allowHost } = site;
  // Another site's name pointed at 127.0.0.1 (DNS rebinding) arrives with that name as Host.
  const name = request.headers.host?.toLowerCase();
  if (name !== `127.0.0.1:${port}` && name !== `localhost:${port}` && (!name || name !== allowHost)) {
    return json(response, 403, { error: `Open http://127.0.0.1:${port}/ instead. To reach the board by another name through a proxy, start it with ${ctx.commands.tickets} ui --allow-host <name>.` });
  }
  const [path = '/', query] = (request.url ?? '/').split('?');
  const acting = path === '/api/action';
  const method = acting ? 'POST' : 'GET';
  if (request.method !== method) return send(response, 405, 'text/plain; charset=utf-8', `${method} only.\n`, { Allow: method });
  try {
    // A proxy may send any Host, so with one in front no request counts as coming from this computer. The page itself holds nothing.
    if (allowHost && path.startsWith('/api/') && !sameKey(request.headers['x-factory-key'], site.key!)) throw noKey(ctx);
    if (acting) await act(site, request, response);
    else if (path.startsWith('/files/')) ticketFile(site, path.slice('/files/'.length), name, response);
    else await look(site, path, new URLSearchParams(query), request, response);
  } catch (error) {
    const message = withoutRoot(ctx, (error as Error).message);
    if (error instanceof Refused) return json(response, error.status, { error: message });
    // An action's own error says what to do. Reading fails on a ticket file caught half-edited: the next poll tries again.
    json(response, acting ? 409 : 500, { error: acting ? message : `${message}\nFix it, then check with: ${ctx.commands.tickets} doctor` });
  }
}

/** `port` is binding: taken means failure. Without it, `preferred` or else any free one. */
export async function startUi(ctx: Context, { port, preferred = DEFAULT_PORT, readOnly = false, allowHost, restart, updates, key: handed, keptPauses }: { /** For tests. */ keptPauses?: readonly number[]; port?: number; preferred?: number; readOnly?: boolean; allowHost?: string; restart?: () => void; updates?: Updates; key?: string } = {}): Promise<Ui> {
  // A board that starts itself again hands its key on, so that the open page keeps working.
  const key = allowHost ? keptKey(ctx, readOnly) : readOnly ? undefined : handed ?? randomBytes(24).toString('base64url');
  // The page is kept with the version it belongs to: an update on disk must not pair a new page with this older server.
  factoryVersion();
  const site: Site = { ctx, port: 0, key, readOnly, allowHost, jobs: new Jobs(), agents: new Agents(), files: new Files(), assets: readAssets(), lists: new Lists(), changes: 0, configAt: statSync(join(ctx.root, CONFIG_FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0, restart, updates };
  const server = createServer((request, response) => void handle(site, request, response));
  try {
    await listen(server, port ?? preferred);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    // The proxy points at one port.
    if (port !== undefined || allowHost) throw new Error(`Port ${port ?? preferred} is taken. Choose another with ${ctx.commands.tickets} ui --port <n>, or run ${ctx.commands.tickets} ui to take a free one.`, { cause: error });
    await listen(server, 0);
  }
  site.port = (server.address() as AddressInfo).port;
  const { port: bound, jobs } = site;
  let idle: NodeJS.Timeout | undefined;
  if (updates) {
    jobs.hold = () => (updates.view().state === 'installing' ? 'factory is being updated. Start this once the board is back.' : undefined);
    updates.watch(ctx);
    // Installed, but something was still running then: the board starts again as soon as nothing is.
    idle = setInterval(() => {
      if (!site.restart || !newerOnDisk() || updates.view().state === 'installing' || jobs.running()) return;
      if (stateNow(site).runs.some((run) => run.state === 'running')) return;
      clearInterval(idle);
      site.restart();
    }, IDLE_MS).unref();
  }
  // The settings as they are at each look, so a change counts without a restart.
  const latest = () => {
    refresh(site);
    return site.ctx;
  };
  // Usage that ran out is waited for: there is nobody to start it again later.
  if (!readOnly) site.kept = new KeptRuns({ ctx: latest,
    // Never what was read a moment ago: a run it does not list yet would be started twice.
    state: () => { forget(site); return stateNow(site); }, pauses: keptPauses, output: (job) => jobs.output(site.ctx, job) ?? '', start: (id) => start(site.ctx, jobs, { ids: [id], parallel: 1, wait: true }).job });
  const watched = notifies(ctx) ? [watchLimits(latest, site.agents), watchEvents(latest)] : [];
  return {
    // After the #, so a browser keeps the key to itself: it is in no request line and no Referer.
    url: `${allowHost ? `https://${allowHost}` : `http://127.0.0.1:${bound}`}/${key ? `#key=${key}` : ''}`,
    port: bound,
    key,
    jobs,
    close: () => new Promise((resolve) => {
      for (const unwatch of watched) unwatch();
      site.kept?.close();
      clearInterval(idle);
      updates?.close();
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
