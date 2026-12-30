import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { newerOnDisk } from '../src/factory-version.ts';
import { rememberPull } from '../src/release/pulls.ts';
import { writeStatus } from '../src/runner-status/status.ts';
import { uiCommand } from '../src/cli/ui.ts';
import { Agents, stateOf } from '../src/usage/agents.ts';
import { agentArgs } from '../src/ui/actions.ts';
import { readAssets } from '../src/ui/assets.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { uiState } from '../src/state/state.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
const open: Ui[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((ui) => ui.close()));
  repo.done();
});

function project(config = {}): Repo {
  repo = tempRepo({ remote: false, config, files: { '.gitignore': '.factory/\n' } });
  return repo;
}
async function serve(options: Parameters<typeof startUi>[1] = { port: 0 }) {
  const ui = await startUi(repo.context(), options);
  open.push(ui);
  return ui;
}
/** fetch() won't send another Host, so this goes through node:http. */
function get(ui: Ui, path: string, { host, method = 'GET' }: { host?: string; method?: string } = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    request({ host: '127.0.0.1', port: ui.port, path, method, headers: host ? { host } : {} }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    }).on('error', reject).end();
  });
}
const running = (ticket: string, phase = 'gate') => writeStatus(join(repo.dir, repo.context().config.paths.runs, ticket), {
  ticket, provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z',
  lastOutputAt: '2026-01-01T10:01:00.000Z', phase, branch: `stub/${ticket}`, worktree: repo.dir,
});
const attempt = (unit: 'usd' | 'credits', amount: number) => ({
  startedAt: '2026-01-01T10:00:00Z', provider: 'stub', agent: 'stub', model: 'echo', effort: 'low', outcome: 'Check passed',
  seconds: 30, promptBytes: 10, tokens: null, cost: { amount, unit, source: 'reported', basis: 'test' },
});

describe('ui state', () => {
  it('shows tickets, what waits on what and on whom, and spend by unit', () => {
    project();
    repo.ticket(1, { agentUsage: [attempt('usd', 1), attempt('credits', 2)] });
    repo.ticket(2, { dependsOn: ['T-001'] });
    repo.ticket(3, { status: 'needs-human', question: 'Which one?' });
    const state = uiState(repo.context());
    expect(state.statuses.map(({ id }) => id)).toEqual(['needs-human', 'in-progress', 'ready', 'backlog', 'done', 'wontfix']);
    expect(state.tickets[0]).toMatchObject({ id: 'T-001', column: 'ready', live: null, agent: 'stub echo', attempts: 2, lastOutcome: 'Check passed' });
    expect(state.tickets[1]).toMatchObject({ dependsOn: ['T-001'], waitingOn: ['T-001'] });
    expect(state.tickets[2]!.needs).toEqual({ kind: 'answer', question: 'Which one?', commands: ['factory answer T-003 "<text>"'] });
    expect(state).toMatchObject({ project: 'work', factory: expect.stringMatching(/^\d+\.\d+\.\d+/) as string });
    expect(state.totals.cost).toBe('2.0 credits + $1.00');
    expect(state.unattended).toBeNull();
    expect(JSON.stringify(state)).not.toContain(repo.dir);
  });

  it('does not list a run that ended with a question as one that died', () => {
    project();
    repo.ticket(1);
    running('T-001', 'waiting for you');
    expect(uiState(repo.context()).runs).toEqual([]);
  });

  it('puts a ticket with a live run in progress, with its phase', () => {
    project();
    repo.ticket(1);
    running('T-001');
    const state = uiState(repo.context());
    expect(state.tickets[0]).toMatchObject({ status: 'ready', column: 'in-progress', live: 'gate' });
    expect(state.runs).toMatchObject([{ ticket: 'T-001', state: 'running', phase: 'gate' }]);
    expect(JSON.stringify(state)).not.toContain(repo.dir);
  });
});

describe('ui jobs', () => {
  it('call a run that only stopped for a person that, not a failure', () => {
    project();
    repo.ticket(1, { status: 'in-progress', criteria: [{ checked: false, text: 'The owner approved it' }] });
    repo.ticket(2);
    const job = (ids: string[]) => ({ id: 1, kind: 'run' as const, ids, command: 'factory run', startedAt: '2026-01-01T10:00:00.000Z', state: 'failed' as const, last: null });
    expect(uiState(repo.context(), [job(['T-001']), job(['T-001', 'T-002']), job([])]).jobs.map(({ state }) => state)).toEqual(['needs you', 'failed', 'failed']);
  });
});

describe('ui server', () => {
  it('serves the page and the state with strict headers, and writes nothing', async () => {
    project();
    repo.ticket(1);
    const before = repo.git('status', '--porcelain', '--ignored');
    const ui = await serve();
    const page = await get(ui, '/');
    expect(page.status).toBe(200);
    // Not 'self': a ticket's own files are served from here too.
    expect(page.headers['content-security-policy']).toContain(`style-src http://127.0.0.1:${ui.port}/ui/; script-src http://127.0.0.1:${ui.port}/ui/;`);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'; connect-src 'self'");
    expect(page.headers['content-security-policy']).not.toContain('unsafe');
    const state = await get(ui, '/api/state', { host: `localhost:${ui.port}` });
    expect(state.status).toBe(200);
    expect(state.headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
    expect(state.headers['access-control-allow-origin']).toBeUndefined();
    expect((JSON.parse(state.body) as { tickets: unknown[] }).tickets).toHaveLength(1);
    await get(ui, '/api/changes?id=T-001');
    expect(repo.git('status', '--porcelain', '--ignored')).toBe(before);
  });

  it('sends the state again only when it changed, and packed', async () => {
    project();
    repo.ticket(1);
    const ui = await serve();
    const ask = (have?: string) => fetch(`http://127.0.0.1:${ui.port}/api/state`, { headers: { ...have && { 'X-Factory-Have': have } } });
    const first = await ask();
    expect(first.headers.get('content-encoding')).toBe('gzip');
    expect(await first.json()).toMatchObject({ tickets: [{ id: 'T-001' }] });
    const mark = first.headers.get('x-factory-state')!;
    expect((await ask(mark)).status).toBe(204);
    repo.ticket(2);
    // Requests that come together share one look at the project.
    await new Promise((resolve) => setTimeout(resolve, 750));
    expect((await ask(mark)).status).toBe(200);
  });

  it('refuses another host, another method and unknown ids', async () => {
    project();
    repo.ticket(1);
    const ui = await serve();
    expect((await get(ui, '/api/state', { host: `evil.test:${ui.port}` })).status).toBe(403);
    expect((await get(ui, '/', { host: '127.0.0.1' })).status).toBe(403);
    expect((await get(ui, '/api/state', { method: 'POST' })).status).toBe(405);
    expect((await get(ui, '/api/action')).status).toBe(405);
    expect((await get(ui, '/api/changes?id=T-999')).status).toBe(404);
    expect((await get(ui, '/api/changes?id=--output%3Dx')).status).toBe(404);
    expect((await get(ui, '/nothing')).status).toBe(404);
  });

  it('lists what a ticket branch changes against main', async () => {
    project();
    repo.ticket(1);
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    repo.write('new file.txt', 'one\ntwo\n');
    repo.commit('work');
    repo.git('checkout', '--quiet', 'main');
    const answer = await get(await serve(), '/api/changes?id=T-001');
    expect(JSON.parse(answer.body)).toEqual({ branches: [{ name: 'stub/T-001', files: [{ path: 'new file.txt', added: 2, deleted: 0 }] }] });
    const diff = (path: string, branch = 'stub/T-001') => get(open[0]!, `/api/diff?${new URLSearchParams({ id: 'T-001', branch, path })}`);
    expect((JSON.parse((await diff('new file.txt')).body) as { diff: string }).diff).toContain('+two');
    for (const [path, branch] of [['package.json'], ['../secret'], ['new file.txt', '--output=x']] as const) expect((await diff(path, branch)).status).toBe(404);
  });

  it('names a broken ticket and recovers once it is fixed', async () => {
    project();
    repo.ticket(1);
    const good = repo.read('docs/tickets/T-001-sample.json');
    const ui = await serve();
    repo.write('docs/tickets/T-001-sample.json', '{');
    const broken = await get(ui, '/api/state');
    expect(broken.status).toBe(500);
    expect((JSON.parse(broken.body) as { error: string }).error).toBe('T-001-sample.json: invalid JSON\nFix it, then check with: factory doctor');
    repo.write('docs/tickets/T-001-sample.json', good);
    expect((await get(ui, '/api/state')).status).toBe(200);
  });

  it('fails on a taken port it was given, and takes a free one otherwise', async () => {
    project();
    const first = await serve();
    await expect(startUi(repo.context(), { port: first.port })).rejects.toThrow(`Port ${first.port} is taken. Choose another with factory ui --port <n>`);
    expect((await serve({ preferred: first.port })).port).not.toBe(first.port);
  });

  it('refuses a port that is not one', async () => {
    project();
    for (const port of ['0', '65536', 'x', '4.5']) await expect(uiCommand(repo.context(), { port })).rejects.toThrow('--port takes a number');
  });
});

/** What the page sends. `over` replaces headers; undefined drops one. */
async function post(ui: Ui, body: unknown, over: Record<string, string | undefined> = {}) {
  const origin = `http://127.0.0.1:${ui.port}`;
  const headers = Object.entries({ origin, 'content-type': 'application/json', 'x-factory-key': ui.key, ...over }).filter((pair): pair is [string, string] => pair[1] !== undefined);
  const response = await fetch(`${origin}/api/action`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: response.status, ...await response.json() as { message?: string; error?: string; id?: string } };
}
const cardOf = (id: string) => uiState(repo.context()).tickets.find((ticket) => ticket.id === id)!;

describe('ui actions', () => {
  it('need this page, its key and JSON, and are off with --read-only', async () => {
    project();
    repo.ticket(1);
    const ui = await serve();
    const note = { action: 'note', id: 'T-001', text: 'Hello' };
    expect(ui.url).toBe(`http://127.0.0.1:${ui.port}/#key=${ui.key}`);
    for (const over of [{ origin: 'http://evil.test' }, { origin: undefined }, { 'x-factory-key': 'wrong' }, { 'x-factory-key': undefined }]) expect((await post(ui, note, over)).status).toBe(403);
    expect((await post(ui, note, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(ui, '{')).status).toBe(400);
    expect((await post(ui, { ...note, text: 'x'.repeat(8_000_000) })).status).toBe(413);
    // The key is in no answer: reading the board must not be enough to change it.
    for (const path of ['/', '/api/state']) expect((await get(ui, path)).body).not.toContain(ui.key!);
    const closed = await serve({ port: 0, readOnly: true });
    expect(closed.url).not.toContain('key');
    expect(await post(closed, note, { 'x-factory-key': ui.key })).toMatchObject({ status: 403, error: expect.stringContaining('read-only') as string });
    expect(repo.git('status', '--porcelain')).toBe('');
    expect((await post(ui, note)).status).toBe(200);
    expect(repo.readTicket('T-001').notes!.at(-1)!.text).toBe('Hello');
  });

  it('create, edit, move, assign and answer as the commands do', async () => {
    project();
    const ui = await serve();
    const fields = { title: 'A $(touch pwned) title', type: 'bug', priority: 'P1', epic: 'Page', what: 'Do it.', criteria: ['One', 'Two'] };
    expect(await post(ui, { action: 'create', ...fields, ready: false })).toMatchObject({ status: 200, id: 'T-001' });
    expect(cardOf('T-001')).toMatchObject({ status: 'backlog', title: fields.title, criteria: [{ checked: false, text: 'One' }, { checked: false, text: 'Two' }] });
    const version = cardOf('T-001').fingerprint;
    expect((await post(ui, { action: 'edit', id: 'T-001', version, ...fields, title: 'Better', criteria: ['Two'] })).status).toBe(200);
    expect(cardOf('T-001')).toMatchObject({ title: 'Better', criteria: [{ checked: false, text: 'Two' }] });
    // Begun before the last edit.
    expect(await post(ui, { action: 'edit', id: 'T-001', version, ...fields })).toMatchObject({ status: 409, error: expect.stringContaining('changed while you were editing') as string });
    expect(cardOf('T-001').title).toBe('Better');
    expect((await post(ui, { action: 'move', id: 'T-001', status: 'ready' })).status).toBe(200);
    expect((await post(ui, { action: 'move', id: 'T-001', status: 'needs-human' })).status).toBe(400);
    expect((await post(ui, { action: 'recommend', id: 'T-001', agent: 'claude', model: 'opus', effort: 'high', why: 'Hard.' })).status).toBe(200);
    expect(cardOf('T-001')).toMatchObject({ status: 'ready', recommended: { agent: 'claude', model: 'opus', effort: 'high' } });
    expect((await post(ui, { action: 'recommend', id: 'T-001', agent: 'claude', model: 'opsu', why: 'Typo.' })).status).toBe(409);
    expect((await post(ui, { action: 'answer', id: 'T-001', text: 'Yes' })).status).toBe(409);
    repo.ticket(2, { status: 'needs-human', question: 'Which?' });
    expect((await post(ui, { action: 'answer', id: 'T-002', text: '--the first' })).status).toBe(200);
    expect(repo.readTicket('T-002')).toMatchObject({ status: 'ready', answer: '--the first' });
    expect((await post(ui, { action: 'note', id: 'T-999', text: 'x' })).status).toBe(404);
    expect((await post(ui, { action: 'delete', id: 'T-001' })).status).toBe(400);
  });

  it('offer only what fits: drafts are accepted before they run, and a running ticket is left alone', async () => {
    project();
    repo.ticket(1, { draft: true, status: 'backlog' });
    repo.ticket(2);
    repo.ticket(3, { dependsOn: ['T-001'] });
    running('T-002');
    const ui = await serve();
    expect(cardOf('T-001').can).toEqual(['note', 'move', 'accept', 'edit', 'recommend']);
    expect(cardOf('T-002').can).toEqual([]);
    expect(cardOf('T-003').can).not.toContain('run');
    for (const id of ['T-001', 'T-002', 'T-003']) expect((await post(ui, { action: 'run', ids: [id], parallel: 1 })).status).toBe(409);
    expect((await post(ui, { action: 'note', id: 'T-002', text: 'x' })).error).toContain('being run');
    expect((await post(ui, { action: 'accept', id: 'T-001' })).status).toBe(200);
    expect(cardOf('T-001').can).toContain('run');
    expect(uiState(repo.context(), [], true).tickets.every(({ can }) => !can.length)).toBe(true);
  });

  it('approve and ask for changes where the run left the ticket: on its branch', async () => {
    project();
    const criteria = [{ checked: true, text: 'It is done.' }, { checked: false, text: 'The owner approved it.' }];
    for (const n of [1, 2]) {
      const id = repo.ticket(n, { criteria: criteria.map((c) => ({ ...c, checked: false })), status: 'in-progress' });
      repo.git('checkout', '--quiet', '-b', `stub/${id}`);
      const path = `docs/tickets/${id}-sample.json`;
      repo.write(path, JSON.stringify({ ...JSON.parse(repo.read(path)) as object, criteria }, null, 2));
      repo.commit('work');
      repo.git('checkout', '--quiet', 'main');
    }
    const ui = await serve();
    expect(cardOf('T-001')).toMatchObject({ needs: { kind: 'approve' }, can: ['note', 'move', 'approve', 'changes'] });
    expect((await post(ui, { action: 'approve', id: 'T-001' })).status).toBe(200);
    expect(cardOf('T-001')).toMatchObject({ needs: null, can: ['note', 'move', 'run'] });
    expect((await post(ui, { action: 'changes', id: 'T-002', text: 'Make it blue.' })).status).toBe(200);
    expect(repo.git('show', 'stub/T-002:docs/tickets/T-002-sample.json')).toContain('"changes": "Make it blue."');
    expect(cardOf('T-002').can).toContain('run');
  });

  it('move a ticket on main and where a stopped run left it', async () => {
    project();
    const stopped = (n: number, record: object) => {
      const id = repo.ticket(n);
      const dir = join(repo.dir, '.claude/worktrees', id);
      repo.git('worktree', 'add', '--quiet', '-b', `stub/${id}`, dir);
      const file = join(dir, `docs/tickets/${id}-sample.json`);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')) as object, ...record }, null, 2));
      execFileSync('git', ['commit', '--quiet', '-am', 'work'], { cwd: dir });
    };
    stopped(1, { status: 'in-progress' });
    stopped(2, { status: 'needs-human', question: 'Which?' });
    stopped(3, { status: 'needs-human', question: 'Which?' });
    const ui = await serve();
    expect(cardOf('T-002').needs).toMatchObject({ kind: 'answer', question: 'Which?' });
    for (const [id, status] of [['T-001', 'backlog'], ['T-002', 'wontfix'], ['T-003', 'backlog']] as const) {
      expect((await post(ui, { action: 'move', id, status })).status).toBe(200);
      expect(cardOf(id)).toMatchObject({ status, needs: null });
      expect(repo.readTicket(id).status).toBe(status);
    }
  });

  it('run a ticket in a worktree, show its output and say it waits to be merged', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } }, files: { '.gitignore': '.cache/\n.claude/\n' } });
    repo.ticket(1);
    repo.plan({ 'T-001': [{ write: { 'one.txt': 'one' } }] });
    const ui = await serve();
    const ctx = repo.context();
    expect((await post(ui, { action: 'run', ids: ['T-001'], parallel: 1 })).message).toBe('Started T-001.');
    expect((await post(ui, { action: 'run', ids: ['T-001'], parallel: 1 })).status).toBe(409);
    await expect.poll(() => ui.jobs.list(ctx)[0]!.state, { timeout: 45_000, interval: 100 }).toBe('finished');
    const output = (JSON.parse((await get(ui, '/api/output?id=1')).body) as { text: string }).text;
    expect(output).toContain('finished on stub/T-001');
    expect(output).not.toContain(repo.dir);
    expect(repo.git('branch', '--show-current')).toBe('main');
    expect(cardOf('T-001')).toMatchObject({ live: null, needs: { kind: 'merge', commands: ['git merge --no-ff stub/T-001'] }, can: ['move'] });
    expect((await post(ui, { action: 'dismiss', job: 1 })).status).toBe(200);
    expect(ui.jobs.list(ctx)).toEqual([]);
  });

  it('lead to the pull request of a finished branch, or to where it can be found', () => {
    repo = tempRepo({ config: { git: { mode: 'pr' }, release: { when: 'after-merge' } } });
    repo.ticket(1);
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    repo.ticket(1, { status: 'done', criteria: [{ checked: true, text: 'Works' }] });
    repo.git('push', '--quiet', 'origin', 'stub/T-001');
    repo.git('checkout', '--quiet', 'main');
    const link = () => cardOf('T-001').needs!.link;
    expect(link()).toBeNull(); // A folder has no web page.
    repo.git('remote', 'set-url', 'origin', 'https://user:secret@github.com/example/shop.git');
    expect(link()).toEqual({ url: 'https://github.com/example/shop/compare/main...stub/T-001?expand=1', label: 'Find the pull request' });
    const ctx = repo.context();
    rememberPull(ctx, 'stub/T-001', 'https://github.com/example/shop/pull/7');
    expect(link()).toEqual({ url: 'https://github.com/example/shop/pull/7', label: 'Open the pull request' });
    rememberPull(ctx, 'stub/T-001', 'javascript:alert(1)');
    expect(link()!.label).toBe('Find the pull request');
    rememberPull(ctx, 'stub/T-001', undefined);
    expect(link()!.label).toBe('Find the pull request');
  });

  it('keep a ticket open, and what depends on it waiting, when an answered one finished on its branch', () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } } });
    repo.ticket(1, { status: 'needs-human', question: 'Which one?' });
    repo.ticket(2, { dependsOn: ['T-001'] });
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    repo.ticket(1, { status: 'done', answer: 'The first.', criteria: [{ checked: true, text: 'Works' }] });
    repo.git('checkout', '--quiet', 'main');
    expect(cardOf('T-001')).toMatchObject({ status: 'needs-human', needs: { kind: 'merge' }, can: ['move'] });
    expect(cardOf('T-002').waitingOn).toEqual(['T-001']);
  });

  it('run the queue for one epic only', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } }, files: { '.gitignore': '.cache/\n.claude/\n' } });
    repo.ticket(1, { epic: 'Shop' });
    repo.ticket(2, { epic: 'Mail room' });
    repo.plan({ 'T-002': [{ write: { 'two.txt': 'two' } }] });
    const ui = await serve();
    const ctx = repo.context();
    expect((await post(ui, { action: 'run', ids: [], parallel: 1, epic: 'Mail room' })).message).toBe('Started the queue for Mail room.');
    expect(ui.jobs.list(ctx)[0]).toMatchObject({ epic: 'Mail room', command: expect.stringContaining('"--epic=Mail room"') as string });
    await expect.poll(() => ui.jobs.list(ctx)[0]!.state, { timeout: 45_000, interval: 100 }).toBe('finished');
    expect(cardOf('T-002').needs?.kind).toBe('merge');
    expect(cardOf('T-001')).toMatchObject({ attempts: 0, needs: null });
  });

  it('say why a ticket stands still, and run it again although it stopped blocked', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } }, files: { '.gitignore': '.cache/\n.claude/\n' } });
    repo.ticket(1);
    repo.plan({ 'T-001': [{ status: 'blocked', handoff: 'The test server is down.' }, { write: { 'one.txt': 'one' } }] });
    const ui = await serve();
    const ctx = repo.context();
    const ended = (n: number) => expect.poll(() => ui.jobs.list(ctx).at(-1), { timeout: 45_000, interval: 100 }).toMatchObject({ id: n, state: expect.stringMatching(/failed|finished/) as string });
    await post(ui, { action: 'run', ids: ['T-001'], parallel: 1 });
    await ended(1);
    expect(cardOf('T-001')).toMatchObject({ needs: null, owner: 'stub', stopped: { kind: 'stopped', outcome: 'Blocked', agent: 'stub', why: 'The test server is down.' } });
    expect((await post(ui, { action: 'run', ids: ['T-001'], parallel: 1 })).status).toBe(200);
    await ended(2);
    expect(cardOf('T-001')).toMatchObject({ needs: { kind: 'merge' }, stopped: null });
    // One ticket needs no number on every line, and times are exact, for the browser to convert.
    const output = ui.jobs.output(ctx, 2)!;
    expect(output).not.toMatch(/^\[T-001\]/m);
    expect(output).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ {2}› /m);
  });

  it('hand a ticket to another agent only when there is work to take over', async () => {
    project();
    repo.ticket(1);
    repo.ticket(2);
    repo.git('worktree', 'add', '--quiet', '-b', 'stub/T-002', join(repo.dir, '.claude/worktrees/ticket-T-002'));
    const ctx = repo.context();
    expect(agentArgs(ctx, 'T-001', { agent: 'codex' })).toEqual(['--provider', 'codex']);
    expect(agentArgs(ctx, 'T-002', { agent: 'claude', model: 'opus' })).toEqual(['--handoff', 'claude/opus/']);
    expect(agentArgs(ctx, 'T-002', { agent: 'stub', model: 'echo', effort: 'low' })).toEqual(['--provider', 'stub', '--model', 'echo', '--effort', 'low']);
    const ui = await serve();
    expect((await post(ui, { action: 'run', ids: ['T-001'], parallel: 1, agent: 'nobody' })).status).toBe(400);
    expect((await post(ui, { action: 'run', ids: ['T-001'], parallel: 1, agent: 'claude', model: 'opsu' })).status).toBe(400);
    expect((await post(ui, { action: 'run', ids: ['T-001', 'T-002'], parallel: 1, agent: 'claude' })).status).toBe(400);
    expect(ui.jobs.list(ctx)).toEqual([]);
  });

  it('run the selected tickets together', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } }, files: { '.gitignore': '.cache/\n.claude/\n' } });
    for (const n of [1, 2, 3]) repo.ticket(n);
    repo.plan({ 'T-001': [{ write: { 'one.txt': '1' } }], 'T-003': [{ write: { 'three.txt': '3' } }] });
    const ui = await serve();
    const ctx = repo.context();
    expect((await post(ui, { action: 'run', ids: ['T-001', 'T-003'], parallel: 2 })).message).toBe('Started T-001, T-003.');
    await expect.poll(() => ui.jobs.list(ctx)[0]!.state, { timeout: 45_000, interval: 100 }).toBe('finished');
    expect(['T-001', 'T-002', 'T-003'].map((id) => cardOf(id).needs?.kind)).toEqual(['merge', undefined, 'merge']);
  });

  it('stop a run and keep its work', async () => {
    repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' } }, files: { '.gitignore': '.cache/\n.claude/\n' } });
    repo.ticket(1);
    repo.plan({ 'T-001': [{ write: { 'half.txt': 'half' }, hang: true }] });
    const ui = await serve();
    const ctx = repo.context();
    await post(ui, { action: 'run', ids: ['T-001'], parallel: 1 });
    await expect.poll(() => repo.exists('.claude/worktrees/ticket-T-001/half.txt'), { timeout: 45_000, interval: 100 }).toBe(true);
    expect((await post(ui, { action: 'dismiss', job: 1 })).status).toBe(409);
    expect((await post(ui, { action: 'stop', job: 1 })).status).toBe(200);
    await expect.poll(() => ui.jobs.list(ctx)[0]!.state, { timeout: 45_000, interval: 100 }).toBe('stopped');
    expect(repo.exists('.claude/worktrees/ticket-T-001/half.txt')).toBe(true);
    expect((await post(ui, { action: 'stop', job: 1 })).status).toBe(409);
  });
});

describe('ui files', () => {
  type Listed = { files: { group: string; path: string; kind: string; url: string | null; problem?: string }[] };
  const listed = async (ui: Ui, id: string) => (JSON.parse((await get(ui, `/api/files?id=${id}`)).body) as Listed).files;
  const raw = (ui: Ui, path: string) => fetch(`http://127.0.0.1:${ui.port}${path}`);

  it('shows review files from the ticket branch, and only what the ticket lists', async () => {
    project();
    repo.ticket(1, { status: 'in-progress' });
    repo.write('secret.txt', 'no');
    repo.commit('more');
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    const path = 'docs/tickets/T-001-sample.json';
    const review = [{ path: 'out/new page.txt', what: 'The text' }, { path: 'gone.png', what: 'The picture' }, { path: '/etc/hosts', what: 'x' }, { path: '../up.txt', what: 'x' }, { path: '.env.local', what: 'x' }];
    repo.write(path, JSON.stringify({ ...JSON.parse(repo.read(path)) as object, criteria: [{ checked: false, text: 'The owner approved it.' }], review }, null, 2));
    repo.write('out/new page.txt', 'from the branch');
    repo.write('.env.local', 'KEY=1');
    repo.git('add', '-f', '.env.local');
    repo.commit('work');
    repo.git('checkout', '--quiet', 'main');
    const ui = await serve();
    const files = await listed(ui, 'T-001');
    expect(files.map(({ url }) => url)).toEqual(['/files/T-001/out/new%20page.txt', null, null, null, null]);
    expect(files[1]!.problem).toContain('does not exist');
    expect(files[2]!.problem).toContain('review T-001 --open');
    const file = await raw(ui, files[0]!.url!);
    expect(await file.text()).toBe('from the branch');
    expect(file.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    for (const other of ['secret.txt', 'package.json', '.env.local', '%2e%2e%2fup.txt', '%2fetc%2fhosts', '.git/config', 'out/other.txt', '%E0%A4%A']) {
      expect((await raw(ui, `/files/T-001/${other}`)).status, other).toBe(404);
    }
    expect((await raw(ui, '/files/T-999/secret.txt')).status).toBe(404);
  });

  it('finds the designs a ticket names, and keeps a mock-up away from the board', async () => {
    project();
    repo.ticket(1, { what: 'Build designs/home.png and designs/shop/ as drawn, see https://example.com/designs/web.png and designs/none.png. Edit index.html.' });
    repo.write('designs/home.png', 'png');
    repo.write('designs/web.png', 'png');
    repo.write('designs/shop/cart.html', '<script src="cart.js"></script>');
    repo.write('designs/shop/cart.js', '1');
    repo.write('designs/shop/notes.txt', 'n');
    repo.write('index.html', '<p>');
    repo.write('app.js', '1');
    symlinkSync('/etc/hosts', join(repo.dir, 'designs/shop/link.png'));
    const ui = await serve();
    const files = await listed(ui, 'T-001');
    expect(files.filter(({ url }) => url).map(({ path, kind }) => [path, kind])).toEqual([['designs/home.png', 'image'], ['designs/shop/cart.html', 'page'], ['designs/shop/link.png', 'image'], ['index.html', 'page']]);
    expect(cardOf('T-001').designs).toBe(true);
    const page = await raw(ui, '/files/T-001/designs/shop/cart.html');
    const policy = page.headers.get('content-security-policy')!;
    expect(policy).toMatch(/^sandbox allow-scripts;/);
    expect(policy).not.toContain('allow-same-origin');
    expect(policy).toContain("connect-src 'none'");
    expect((await raw(ui, '/files/T-001/designs/shop/cart.js')).status).toBe(200);
    // Outside the project through a link; beside a page at the root; not something a page loads.
    for (const other of ['designs/shop/link.png', 'app.js', 'designs/shop/notes.txt', 'designs/web.png']) expect((await raw(ui, `/files/T-001/${other}`)).status, other).toBe(404);
    // What a sandboxed page would send: no origin of its own.
    expect((await post(ui, { action: 'note', id: 'T-001', text: 'x' }, { origin: 'null' })).status).toBe(403);
  });

  it('shows the pictures a finished branch made, which its ticket did not record for review', async () => {
    project({ git: { mode: 'local' } });
    repo.ticket(1);
    repo.ticket(2);
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    const path = 'docs/tickets/T-001-sample.json';
    repo.write(path, repo.read(path).replace('"ready"', '"done"'));
    repo.write('art/banner a.png', 'png');
    repo.write('src/page.html', '<p>');
    repo.commit('work');
    repo.git('checkout', '--quiet', '-b', 'stub/T-002', 'main');
    repo.write('docs/tickets/T-002-sample.json', repo.read('docs/tickets/T-002-sample.json').replace('"ready"', '"done"'));
    repo.write('src/page.html', '<p>');
    repo.commit('no pictures');
    repo.git('checkout', '--quiet', 'main');
    expect([cardOf('T-001').designs, cardOf('T-002').designs]).toEqual([true, false]);
    const ui = await serve();
    const files = await listed(ui, 'T-001');
    // A page can be source code: only a picture is shown without being named.
    expect(files).toMatchObject([{ group: 'made', path: 'art/banner a.png', kind: 'image' }]);
    expect(await (await raw(ui, files[0]!.url!)).text()).toBe('png');
    expect((await raw(ui, '/files/T-001/src/page.html')).status).toBe(404);
    expect(await listed(ui, 'T-002')).toEqual([]);
  });

  it('does not offer to run a ticket whose design is not exported', () => {
    repo = tempRepo({ remote: false, config: { designs: { folder: 'designs', command: 'make-it' } } });
    repo.ticket(1, { criteria: [{ checked: false, text: 'Make it with /design and export it to designs/shop/.' }] });
    expect(cardOf('T-001')).toMatchObject({ missingDesigns: ['designs/shop/'] });
    expect(cardOf('T-001').can).not.toContain('run');
    repo.write('designs/shop/cart.html', '<p>');
    expect(cardOf('T-001')).toMatchObject({ missingDesigns: [], designs: true });
    expect(cardOf('T-001').can).toContain('run');
  });
});

describe('ui agents', () => {
  it('says how full each agent is, asks once, and falls back to the last run', async () => {
    const soon = Math.ceil(Date.now() / 1000) + 3600;
    repo = tempRepo({ remote: false });
    const { dir } = repo;
    // Stand-ins: no test asks a real agent.
    const fake = (name: string, script: string) => {
      const file = join(dir, name);
      writeFileSync(file, `#!/bin/sh\n${script}\n`);
      chmodSync(file, 0o755);
      return file;
    };
    writeFileSync(join(dir, '.git/factory-limits-agy.json'), JSON.stringify({ capturedAt: '2026-01-01T00:00:00.000Z', windows: [
      { name: '5h', minutes: 300, usedPercent: 10, resetsAt: 1700000000 }, { name: 'limit', minutes: null, usedPercent: 100, resetsAt: soon }] }));
    writeFileSync(join(dir, 'usage'), JSON.stringify({ result: 'Current session: 96% used\nCurrent week (Sonnet only): 100% used' }));
    const ctx = repo.context();
    ctx.env = { ...ctx.env, CODEX_BIN: '/no/such', AGY_BIN: fake('agy', 'exit 1'),
      CLAUDE_BIN: fake('claude', `echo x >> '${join(dir, 'asked')}'\ncat '${join(dir, 'usage')}'`) };
    const agents = new Agents();
    const views = Object.fromEntries((await agents.read(ctx)).map((agent) => [agent.id, agent]));
    expect(views.claude).toMatchObject({ state: 'nearly out', from: 'live', windows: [{ name: '5h', usedPercent: 96, resetsAt: null }, { name: 'weekly sonnet', usedPercent: 100 }] });
    expect(views.codex).toMatchObject({ state: 'missing', windows: [] });
    expect(views.agy).toMatchObject({ state: 'out', from: 'run', windows: [{ name: 'limit', usedPercent: 100, resetsAt: soon }] });
    await agents.read(ctx);
    await agents.read(ctx, true);
    expect(readFileSync(join(dir, 'asked'), 'utf8')).toBe('x\n');
  });

  it('calls an agent ready, filling or out by the windows all its models share', () => {
    const at = (usedPercent: number, name = '5h') => stateOf({ warnAt: 60, stopAt: 95 }, [{ name, usedPercent, resetsAt: null }]);
    expect([at(10), at(60), at(95), at(100), at(100, 'weekly sonnet'), stateOf({ warnAt: 60, stopAt: 95 }, [])]).toEqual(['ready', 'filling', 'nearly out', 'out', 'ready', 'unknown']);
  });
});

describe('ui behind a proxy', () => {
  const allowHost = 'board.example.test';
  /** As the proxy passes it on: its name as Host, HTTPS outside. */
  const via = (ui: Ui, path: string, { key, host = allowHost, method = 'GET', body, origin, cookie }: { key?: string; cookie?: string; host?: string; method?: string; body?: string; origin?: string } = {}) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
      const headers = { host, ...key && { 'x-factory-key': key }, ...cookie && { cookie }, ...origin && { origin }, ...body && { 'content-type': 'application/json' } };
      request({ host: '127.0.0.1', port: ui.port, path, method, headers }, (response) => {
        let text = '';
        response.on('data', (chunk) => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: text }));
      }).on('error', reject).end(body);
    });

  it('can be installed as an app, under its project\'s name for those who have the key', async () => {
    project();
    const ui = await serve({ port: 0, allowHost });
    const manifest = await via(ui, '/manifest.webmanifest');
    expect(manifest.headers['content-type']).toContain('application/manifest+json');
    const app = JSON.parse(manifest.body) as { display: string; start_url: string; icons: { src: string }[] };
    expect(app).toMatchObject({ name: 'Factory board', display: 'standalone', start_url: '/' });
    for (const { src } of app.icons) expect(await via(ui, src)).toMatchObject({ status: 200, headers: { 'content-type': 'image/png' } });
    // The page learns the named one with the key; the address opens nothing else.
    const { app: own } = JSON.parse((await via(ui, '/api/state', { key: ui.key })).body) as { app: { manifest: string; icon: string } };
    const named = JSON.parse((await via(ui, own.manifest)).body) as typeof app;
    expect(named).toMatchObject({ name: 'work', short_name: 'work', icons: [{ src: own.icon }, { src: own.icon }] });
    expect((await via(ui, own.icon)).status).toBe(200);
    expect(JSON.parse((await via(ui, '/manifest.webmanifest?pass=wrong')).body)).toMatchObject({ name: 'Factory board' });
    expect((await via(ui, '/api/state', { key: own.manifest.split('=')[1] })).status).toBe(401);
    const worker = await via(ui, '/worker.js');
    expect(worker.headers).toMatchObject({ 'content-type': 'text/javascript; charset=utf-8', 'content-security-policy': "default-src 'none'; connect-src 'self'" });
    // It keeps the page and its files, and never an answer about the project.
    expect(worker.body).toMatch(/files = \["\/ui\/\w+\/actions\.js"/);
    // The font is kept too, apart from the rest: a failure to fetch it stops neither the install nor the kept page.
    expect(worker.body).toMatch(/const fonts = \["\/ui\/\w+\/archivo\.woff2"\];/);
    expect(worker.body.match(/const name = .*, files = .*;/)![0]).not.toContain('woff2');
    expect(worker.body).toContain('cache.addAll(files).then(page).then(() => cache.addAll(fonts).catch(() => {}))');
    expect(worker.body).not.toContain('/api/');
    expect((await via(ui, '/')).headers['content-security-policy']).toContain("manifest-src 'self'; worker-src 'self'");
    for (const body of [manifest.body, worker.body]) expect(body).not.toContain(ui.key!);
    expect((await via(ui, '/manifest.webmanifest', { host: 'evil.test' })).status).toBe(403);
  });

  it('sends the page with the project\'s name to a browser that has shown the key', async () => {
    project({ project: { name: 'A & "B" <c>' } });
    const ui = await serve({ port: 0, allowHost });
    const plain = await via(ui, '/');
    expect(plain.body).toContain('<meta name="apple-mobile-web-app-title" content="Factory">');
    expect(plain.body).not.toMatch(/A &|\{\{/);
    expect((await via(ui, '/api/state')).headers['set-cookie']).toBeUndefined();

    const [given] = (await via(ui, '/api/state', { key: ui.key })).headers['set-cookie'] as string[];
    expect(given).toMatch(/; HttpOnly; SameSite=Lax; Secure$/);
    expect(given).not.toContain(ui.key!);
    const cookie = given!.split(';')[0]!;
    const { body } = await via(ui, '/', { cookie: `other=1; ${cookie}` });
    expect(body).toContain('content="A &#38; &#34;B&#34; &#60;c&#62;">');
    expect(body).toMatch(/<link rel="manifest" href="\/manifest\.webmanifest\?pass=[\w-]+"/);
    expect(body).toMatch(/<link rel="apple-touch-icon" href="\/icon\.png\?color=\d"/);
    const tab = /<link rel="icon" href="(\/icon-small\.png\?color=\d)"/.exec(body)![1]!;
    expect(await via(ui, tab)).toMatchObject({ status: 200, headers: { 'content-type': 'image/png' } });
    // It is for the name alone, and is not sent again.
    expect((await via(ui, '/api/state', { cookie })).status).toBe(401);
    expect((await via(ui, '/api/state', { key: ui.key, cookie })).headers['set-cookie']).toBeUndefined();
    expect((await via(ui, '/', { cookie: `${cookie}x` })).body).toContain('content="Factory">');
  });

  it('shows nothing without the key, under any name, and takes changes from its own HTTPS page only', async () => {
    project();
    repo.ticket(1);
    const ui = await serve({ port: 0, allowHost });
    expect(ui.url).toBe(`https://${allowHost}/#key=${ui.key}`);
    const page = await via(ui, '/');
    expect(page.status).toBe(200);
    expect(page.body).not.toContain(ui.key!);
    // A proxy may rewrite Host, so this computer's own names get no exception.
    for (const host of [allowHost, `127.0.0.1:${ui.port}`]) {
      for (const path of ['/api/state', '/api/today', '/api/tickets', '/api/ticket?id=T-001', '/api/settings', '/api/commands', '/api/agents', '/api/changes?id=T-001', '/api/files?id=T-001', '/api/diff?id=T-001', '/api/output?id=1', '/files/T-001/a.png', '/files/x/T-001/a.png']) {
        expect((await via(ui, path, { host })).status, `${host} ${path}`).toBe(401);
        expect((await via(ui, path, { host, key: path.startsWith('/api/') ? 'wrong' : undefined })).status).toBe(401);
      }
      expect((await via(ui, '/api/state', { host, key: ui.key })).status).toBe(200);
    }
    expect((await via(ui, '/api/state', { host: 'evil.test', key: ui.key })).status).toBe(403);
    const note = { method: 'POST', body: JSON.stringify({ action: 'note', id: 'T-001', text: 'Hi' }), key: ui.key };
    for (const origin of [undefined, 'null', `http://${allowHost}`, 'https://evil.test']) expect((await via(ui, '/api/action', { ...note, origin })).status).toBe(403);
    expect((await via(ui, '/api/action', { ...note, origin: `https://${allowHost}` })).status).toBe(200);
  });

  it('gives each ticket a pass for its own files only', async () => {
    project();
    repo.ticket(1, { what: 'As in designs/one/' });
    repo.ticket(2, { what: 'As in designs/two.png' });
    repo.write('designs/one/page.html', '<script src="a.js"></script>');
    repo.write('designs/one/a.js', '1');
    repo.write('designs/two.png', 'png');
    const ui = await serve({ port: 0, allowHost });
    const url = async (id: string) => (JSON.parse((await via(ui, `/api/files?id=${id}`, { key: ui.key })).body) as { files: { url: string }[] }).files[0]!.url;
    const [one, two] = [await url('T-001'), await url('T-002')];
    expect(one).not.toContain(ui.key!);
    const page = await via(ui, one);
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain(`default-src https://${allowHost}${one.replace('designs/one/page.html', '')} `);
    expect((await via(ui, one.replace('page.html', 'a.js'))).status).toBe(200);
    expect((await via(ui, two)).status).toBe(200);
    expect((await via(ui, one.replace('T-001/designs/one/page.html', 'T-002/designs/two.png'))).status).toBe(401);
  });

  it('keeps its key between starts, private and apart from the read-only one', async () => {
    project();
    repo.ticket(1);
    const first = await serve({ port: 0, allowHost });
    const again = await serve({ port: 0, allowHost });
    const reading = await serve({ port: 0, allowHost, readOnly: true });
    expect(again.key).toBe(first.key);
    expect(reading.key).not.toBe(first.key);
    if (process.platform !== 'win32') expect(statSync(join(repo.dir, '.git/factory-ui-key')).mode & 0o777).toBe(0o600);
    expect((await via(reading, '/api/state', { key: reading.key })).status).toBe(200);
    expect((await via(reading, '/api/action', { method: 'POST', body: '{}', key: reading.key, origin: `https://${allowHost}` })).status).toBe(403);
    expect(repo.git('status', '--porcelain')).not.toContain('key');
    // Without a proxy nothing is kept.
    expect((await serve()).key).not.toBe(first.key);
  });

  it('refuses a name with a scheme or a path', async () => {
    project();
    for (const name of ['https://board.example.test', 'board.example.test/x', '']) await expect(uiCommand(repo.context(), { 'allow-host': name })).rejects.toThrow('without https:// or a path');
  });
});

describe('ui after an update', () => {
  it('tells which version has taken its place on disk', () => {
    expect(newerOnDisk()).toBeNull();
    expect(newerOnDisk(() => '99.0.0')).toBe('99.0.0');
    expect(newerOnDisk(() => { throw new Error('half installed'); })).toBeNull();
  });
});

describe('ui page', () => {
  it('never parses text as HTML and asks nothing of other hosts', () => {
    project();
    const { html, files } = readAssets();
    // A font is packed bytes, not text to be read.
    for (const [name, text] of [['index.html', html], ...[...files].filter(([name]) => !name.endsWith('.woff2')).map(([name, { body }]) => [name, body.toString()])]) {
      expect(text, name).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|srcdoc/);
      expect(text, name).not.toMatch(/https?:\/\/|['"(]\/\/|@import|\sstyle=/);
      expect(text!.match(/\ssrc="(?!\/ui\/\{\{mark\}\}\/)/), name).toBeNull();
    }
    expect(html.match(/<link[^>]*href="[^"]*"/g)?.map((link) => /href="(.*)"/.exec(link)![1])).toEqual(['{{manifest}}', '{{tab}}', '{{icon}}', '/ui/{{mark}}/app.css', '/ui/{{mark}}/core.js', '/ui/{{mark}}/asks.js', '/ui/{{mark}}/today.js']);
  });

  it('serves its font as it is, to be kept, and lets the page use only its own', async () => {
    project();
    const ui = await serve(), { mark, files } = readAssets();
    const font = await fetch(`http://127.0.0.1:${ui.port}/ui/${mark}/archivo.woff2`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    expect([font.status, font.headers.get('content-type'), font.headers.get('content-encoding'), font.headers.get('cache-control')]).toEqual([200, 'font/woff2', null, 'public, max-age=31536000, immutable']);
    expect(Buffer.from(await font.arrayBuffer())).toEqual(files.get('archivo.woff2')!.body);
    expect((await get(ui, '/')).headers['content-security-policy']).toContain("font-src 'self';");
    // The licence comes with the package, and is not part of the page.
    expect(files.has('archivo-LICENSE.txt')).toBe(false);
    expect(files.get('app.css')!.body.toString()).toContain('url(archivo.woff2)');
  });

  it('sends scripts and styles without their comment lines, still as scripts', async () => {
    const { files } = readAssets();
    for (const [name, { body }] of files) {
      if (name.endsWith('.woff2')) continue;
      expect(body.toString(), name).not.toMatch(/^\s*(\/\*|\/\/)/m);
      if (name.endsWith('.js')) expect(spawnSync(process.execPath, ['--check', '--input-type=module'], { input: body }).status, name).toBe(0);
    }
  });

  it('is small to begin with, packed, and kept by the browser until it changes', async () => {
    project();
    const ui = await serve(), { mark, files } = readAssets();
    const packed = await Promise.all(['/', ...['app.css', 'main.js', 'core.js', 'asks.js', 'today.js'].map((name) => `/ui/${mark}/${name}`)].map(async (path) => (await fetch(`http://127.0.0.1:${ui.port}${path}`)).headers));
    expect(packed.map((headers) => headers.get('content-encoding'))).toEqual(packed.map(() => 'gzip'));
    // About three seconds of a slow mobile network.
    expect(packed.reduce((sum, headers) => sum + Number(headers.get('content-length')), 0)).toBeLessThan(25_000);
    expect(packed.map((headers) => headers.get('cache-control'))).toEqual(['no-store', ...Array<string>(5).fill('public, max-age=31536000, immutable')]);
    for (const [name, { body }] of files) {
      if (name.endsWith('.woff2')) continue;
      const plain = await get(ui, `/ui/${mark}/${name}`);
      expect([plain.status, plain.headers['content-encoding'], plain.body], name).toEqual([200, undefined, body.toString()]);
    }
    for (const path of ['/ui/older/core.js', `/ui/${mark}/none.js`, `/ui/${mark}/index.html`, `/ui/${mark}/../ui.html`]) expect((await get(ui, path)).status, path).toBe(404);
  });
});
