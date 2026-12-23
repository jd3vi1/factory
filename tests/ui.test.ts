import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeStatus } from '../src/runner-status/status.ts';
import { uiCommand } from '../src/cli/ui.ts';
import { Agents, stateOf } from '../src/ui/agents.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { uiState } from '../src/ui/state.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
const open: Ui[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((ui) => ui.close()));
  repo.done();
});

function project(): Repo {
  repo = tempRepo({ remote: false, files: { '.gitignore': '.factory/\n' } });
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
    expect(state.totals.cost).toBe('2.0 credits + $1.00');
    expect(state.unattended).toBeNull();
    expect(JSON.stringify(state)).not.toContain(repo.dir);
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

describe('ui server', () => {
  it('serves the page and the state with strict headers, and writes nothing', async () => {
    project();
    repo.ticket(1);
    const before = repo.git('status', '--porcelain', '--ignored');
    const ui = await serve();
    const page = await get(ui, '/');
    expect(page.status).toBe(200);
    const nonce = /script-src 'nonce-([^']+)'/.exec(String(page.headers['content-security-policy']))![1]!;
    expect(page.body).toContain(`<script nonce="${nonce}">`);
    expect(page.body).toContain(`<style nonce="${nonce}">`);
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

describe('ui page', () => {
  it('never parses text as HTML and asks nothing of other hosts', () => {
    project();
    const page = readFileSync(new URL('../templates/ui.html', import.meta.url), 'utf8');
    expect(page).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
    expect(page).not.toMatch(/https?:|['"(]\/\/|<link|@import|\ssrc=|\sstyle=/);
  });
});
