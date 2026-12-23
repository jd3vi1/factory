import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { liveCommand } from '../src/cli/live.ts';
import type { Context } from '../src/context.ts';
import { answerLive, openAddress, runLive, stopOrphans, type LiveOptions } from '../src/live/run.ts';
import { ensureServer, findServer, ServerBusy, stopServer } from '../src/live/server.ts';
import type { LiveQuestion, RunRequest } from '../src/providers/types.ts';

/** A pretend `opencode serve`: the prompt's first word says what its session does. */
const FAKE = `#!/usr/bin/env node
const { createServer } = require('node:http');
const { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const state = existsSync('state.json') ? JSON.parse(readFileSync('state.json', 'utf8')) : { sessions: {}, n: 0 };
// Renamed into place, so that a test never reads half of it.
const save = () => { writeFileSync('state.json.tmp', JSON.stringify(state)); renameSync('state.json.tmp', 'state.json'); };
appendFileSync('starts.log', JSON.stringify({ pid: process.pid, env: process.env }) + '\\n');
const auth = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64');
const listeners = new Set();
const active = new Set();
const forms = {};
const emit = (type, data) => { for (const res of listeners) res.write('data: ' + JSON.stringify({ id: 'evt_' + ++state.n, type, created: Date.now(), data }) + '\\n\\n'); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const end = (id, outcome, extra) => {
  active.delete(id);
  state.sessions[id].messages.push({ id: 'msg_' + ++state.n, type: 'idle', outcome, time: { created: Date.now() } });
  save();
  emit('session.execution.' + outcome, { sessionID: id, ...extra });
};
async function play(id, text) {
  const s = state.sessions[id];
  const m = 'msg_' + ++state.n;
  const at = { sessionID: id, assistantMessageID: m };
  active.add(id);
  await wait(20);
  emit('session.execution.started', { sessionID: id });
  emit('session.step.started', { ...at, snapshot: 'a' });
  const say = (words) => {
    emit('session.text.started', { ...at, ordinal: 0 });
    emit('session.text.ended', { ...at, ordinal: 0, text: words });
    emit('session.step.ended', { ...at, finish: 'stop', cost: 0.5, tokens: { input: 7, output: 2 } });
    end(id, 'succeeded');
  };
  const call = () => {
    emit('session.tool.input.started', { ...at, id: 'c1', name: 'shell' });
    emit('session.tool.called', { ...at, id: 'c1', input: { command: 'make' }, executed: false });
  };
  if (text.startsWith('normal')) {
    s.permission = null;
    emit('permission.asked', { sessionID: id, id: 'per_1' });
    while (!s.permission) await wait(10);
    call();
    emit('session.tool.success', { ...at, id: 'c1', content: [{ type: 'text', text: 'built' }, { type: 'text', text: 'note' }], metadata: { exit: 0 }, executed: false });
    say('done');
  } else if (text.startsWith('question')) {
    const form = { id: 'frm_1', sessionID: id, title: 'Questions', metadata: { kind: 'question' }, fields: [
      { key: 'q0', type: 'string', description: 'Round each line?', options: [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }] },
      { key: 'q1', type: 'string', description: 'Which unit?' },
    ], state: { status: 'pending' } };
    forms[form.id] = form;
    emit('form.created', { form });
    while (form.state.status === 'pending') await wait(10);
    say(JSON.stringify(form.state));
  } else if (text.startsWith('crash')) {
    call();
    await wait(50);
    state.sessions[id].messages.push({ id: m, type: 'assistant', time: { created: 1, completed: 2 }, finish: 'tool-calls', tokens: { input: 3, output: 1 }, content: [] });
    save();
    process.exit(1);
  } else if (text.startsWith('busy')) {
    call();
  } else if (text.startsWith('slow')) {
    for (let i = 0; i < 100 && active.has(id); i++) await wait(100);
  } else if (!text.startsWith('hang')) {
    say('went on');
  }
}
createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(value === undefined ? '' : JSON.stringify(value)); };
    if (req.headers.authorization !== auth) return send(401, {});
    const input = body ? JSON.parse(body) : {};
    const [, api, kind, id, rest, item, action] = url.pathname.split('/');
    const route = req.method + ' ' + (rest ?? id ?? kind);
    if (url.pathname === '/api/info') return send(200, { pid: process.pid });
    if (url.pathname === '/api/pair') return send(200, { code: 'CODE' });
    if (url.pathname === '/api/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"server.connected","data":{}}\\n\\n');
      listeners.add(res);
      return res.on('close', () => listeners.delete(res));
    }
    if (kind === 'experimental') return send(200, { data: [] });
    if (route === 'POST session') {
      const sid = 'ses_' + ++state.n + '_' + Date.now();
      state.sessions[sid] = { info: { id: sid, ...input }, messages: [] };
      save();
      return send(200, { data: state.sessions[sid].info });
    }
    if (route === 'GET active') return send(200, { data: Object.fromEntries([...active].map((one) => [one, {}])) });
    const s = state.sessions[id];
    if (!s) return send(404, {});
    if (route === 'GET ' + id) return send(200, { data: s.info });
    if (route === 'PATCH ' + id || route === 'POST model') return send(204);
    if (route === 'PUT environment') { s.environment = input.variables; save(); return send(204); }
    if (route === 'GET inbox') return send(200, { data: [] });
    if (route === 'GET message') return send(200, { data: [...s.messages].reverse(), cursor: {} });
    if (route === 'POST prompt') {
      const message = { id: 'msg_' + ++state.n, type: 'user', text: input.text, time: { created: Date.now() } };
      s.messages.push(message);
      save();
      play(id, input.text);
      return send(200, { data: message });
    }
    if (route === 'POST interrupt') {
      const was = active.has(id);
      if (was) end(id, 'interrupted', { reason: 'user' });
      return send(200, { interrupted: was });
    }
    if (route === 'GET permission') return send(200, { data: [] });
    if (rest === 'permission') { s.permission = input.decision; return send(204); }
    if (rest === 'form') {
      const form = forms[item];
      if (req.method === 'GET') return send(200, { data: item ? form : Object.values(forms).filter((one) => one.state.status === 'pending') });
      if (form.state.status !== 'pending') return send(409, {});
      form.state = action === 'reply' ? { status: 'answered', answer: input.answer } : { status: 'cancelled', message: url.searchParams.get('message') };
      send(204);
      return emit(action === 'reply' ? 'form.replied' : 'form.cancelled', { id: item, sessionID: id });
    }
    send(404, {});
  });
}).listen(port, '127.0.0.1');
`;

const dir = mkdtempSync(join(tmpdir(), 'factory-live-'));
const bin = join(dir, 'opencode.cjs');
writeFileSync(bin, FAKE);
chmodSync(bin, 0o755);
const gitDirs: string[] = [];

/** A project of its own: the fake keeps its state in the folder it is started in. */
function project() {
  const root = mkdtempSync(join(dir, 'project-'));
  gitDirs.push(root);
  const env = { PATH: process.env.PATH, OPENCODE_BIN: bin, FACTORY_RUN: 'T-1', OPENCODE_CONFIG_CONTENT: '{"model":"a/b","snapshots":true}' };
  return { root, gitDir: root, env };
}
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const starts = (root: string) => readFileSync(join(root, 'starts.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { pid: number; env: NodeJS.ProcessEnv });

function run(at: ReturnType<typeof project>, prompt: string, extra: Partial<RunRequest> & { questionMs?: number } = {}, options: LiveOptions = {}) {
  const events: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const asked: (LiveQuestion | null)[] = [];
  let session = '';
  const { questionMs = 60_000, ...rest } = extra;
  const done = runLive({
    cwd: at.root, prompt, model: { id: 'mock/m1' }, effort: 'default', schemaPath: '', env: { ...at.env, PORT_BASE: '41000' }, tracePath: join(at.root, 'trace.jsonl'),
    live: { gitDir: at.gitDir, root: at.root, ticket: 'T-1', title: 'Add a sample', questionMs, onSession: (id) => { session = id; }, onQuestion: (question) => asked.push(question) },
    ...rest,
  }, { providerID: 'mock', id: 'm1' }, (event) => events.push(event), { settleMs: 100, interruptGraceMs: 100, ...options });
  return { done, events, asked, session: () => session, types: () => events.map((event) => event.type) };
}
const until = async (check: () => unknown) => { while (!check()) await sleep(20); };

afterEach(async () => {
  for (const gitDir of gitDirs.splice(0)) await stopServer({ gitDir, force: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the live view server', () => {
  it('starts once for several callers, keeps its password private and leaves a taken port alone', async () => {
    const at = project();
    const other = createServer().listen(0, '127.0.0.1');
    await once(other, 'listening');
    const { port } = other.address() as { port: number };
    const [one, two] = await Promise.all([ensureServer({ ...at, port }), ensureServer({ ...at, port })]);
    other.close();
    expect(two).toEqual(one);
    expect(one.url).not.toContain(`:${port}`);
    expect(starts(at.root)).toHaveLength(1);
    expect(statSync(join(at.gitDir, 'factory-live.json')).mode & 0o777).toBe(0o600);
    const { env } = starts(at.root)[0]!;
    expect(env.FACTORY_RUN).toBeUndefined();
    expect(env.OPENCODE_CONFIG_CONTENT).toBe(at.env.OPENCODE_CONFIG_CONTENT);
    expect(env.OPENCODE_DISABLE_AUTOUPDATE).toBe('1');
    expect(await openAddress({ gitDir: at.gitDir, session: 'ses_1', base: 'https://box.test/' }))
      .toEqual({ web: 'https://box.test/?session=ses_1#pair=CODE', app: 'opencode://session/ses_1' });

    // A record whose password the process on that port does not take is not ours to stop.
    writeFileSync(join(at.gitDir, 'factory-live.json'), JSON.stringify({ ...one, password: 'wrong' }));
    expect(await findServer(at)).toBeUndefined();
    expect(await stopServer(at)).toBe(false);
    expect(() => process.kill(one.pid, 0)).not.toThrow();
    process.kill(one.pid, 'SIGKILL');
  });

  it('will not stop under a running session without being told to, and stops one whose runner is gone', async () => {
    const at = project();
    const going = run(at, 'slow');
    await until(() => going.types().includes('step_start'));
    await expect(stopServer(at)).rejects.toThrow(ServerBusy);
    const ctx = { root: at.root, git: () => '.', commands: { tickets: 'factory' }, config: { agents: { opencode: {} } }, log: () => {}, env: at.env } as unknown as Context;
    await expect(liveCommand(ctx, { stop: true })).rejects.toThrow('factory live --stop --force');

    expect(await stopOrphans(at)).toEqual([]);
    const file = join(at.root, 'state.json');
    expect(json(file).sessions[going.session()].info.metadata).toEqual({ factory: 1, ticket: 'T-1', pid: process.pid });
    expect(await stopServer({ ...at, force: true })).toBe(true);
    expect(await going.done).toMatchObject({ launched: true, failure: 'exit 1' });
    expect(starts(at.root)).toHaveLength(1);
  });
});

describe('a live run', () => {
  it('approves what is asked and reports the run as `opencode run` would', async () => {
    const at = project();
    const { done, events, session } = run(at, 'normal');
    const result = await done;
    expect(result).toEqual({ launched: true, sessionId: session() });
    expect(events.map((event) => event.type)).toEqual(['step_start', 'tool_use', 'text', 'step_finish']);
    expect(events[1]!.part).toMatchObject({ tool: 'shell', id: 'c1', state: { status: 'completed', input: { command: 'make' }, output: 'built', metadata: { metadata: { exit: 0 } } } });
    expect(events[3]!.part).toMatchObject({ reason: 'stop', cost: 0.5, tokens: { input: 7, output: 2 } });
    expect(readFileSync(join(at.root, 'trace.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))).toEqual(events);
    const stored = json(join(at.root, 'state.json')).sessions[session()];
    expect(stored.info).toMatchObject({ title: 'T-1 Add a sample', model: { providerID: 'mock', id: 'm1' }, location: { directory: at.root } });
    expect(stored.permission).toBe('once');
    expect(stored.environment).toMatchObject({ PORT_BASE: '41000', FACTORY_RUN: 'T-1' });
    expect(stored.environment.OPENCODE_CONFIG_CONTENT).toBeUndefined();
  });

  it('passes a question on and takes one answer', async () => {
    const at = project();
    const going = run(at, 'question');
    await until(() => going.asked.length);
    const question = going.asked[0]!;
    expect(question).toMatchObject({ text: '1. Round each line?\n2. Which unit?', options: [{ value: 'Yes' }, { value: 'No' }] });
    const answer = { gitDir: at.gitDir, session: going.session(), question: question.id, answer: 'Yes\ncents' };
    expect(await answerLive(answer)).toBe(true);
    expect(await answerLive(answer)).toBe(false);
    await going.done;
    expect(going.asked.at(-1)).toBeNull();
    expect(JSON.parse(going.events.find((event) => event.type === 'text')!.part.text).answer).toEqual({ q0: 'Yes', q1: 'cents' });
  });

  it('tells the agent to stop when nobody answers, and does not count the wait against the run', async () => {
    const going = run(project(), 'question', { questionMs: 600, idleMs: 300, timeoutMs: 400 });
    expect((await going.done).failure).toBeUndefined();
    const said = going.events.find((event) => event.type === 'text')!.part.text;
    expect(said).toContain('cancelled');
    expect(said).toContain('status \\"blocked\\"');
    expect(going.asked.at(-1)).toBeNull();
  });

  it('brings a dead server back and goes on in the same session once', async () => {
    const at = project();
    const going = run(at, 'crash');
    expect(await going.done).toEqual({ launched: true, sessionId: going.session() });
    expect(starts(at.root)).toHaveLength(2);
    // The step whose end was never told is read back from the stored messages.
    expect(going.types()).toEqual(['step_start', 'step_finish', 'step_start', 'text', 'step_finish']);
    const stored = json(join(at.root, 'state.json')).sessions[going.session()];
    expect(stored.messages.filter((message: { type: string }) => message.type === 'user')).toHaveLength(2);
    expect(stored.environment.PORT_BASE).toBe('41000');
  });

  it('stops a silent run, but not one whose command is still going', async () => {
    const at = project();
    const silent = run(at, 'hang', { idleMs: 300 });
    expect(await silent.done).toMatchObject({ launched: true, failure: 'stalled: no output for 0 s' });
    const busy = run(at, 'busy', { idleMs: 200, timeoutMs: 900 });
    expect(await busy.done).toMatchObject({ failure: 'timed out after 1 s' });
  });

  it('serves with factory’s settings when started by hand', async () => {
    const at = project();
    const ctx = { root: at.root, git: () => '.', commands: { tickets: 'factory' }, config: { agents: { opencode: { url: 'https://box.test' } } }, log: (line: string) => said.push(line), env: at.env } as unknown as Context;
    const said: string[] = [];
    await liveCommand(ctx, { start: true });
    expect(JSON.parse(starts(at.root)[0]!.env.OPENCODE_CONFIG_CONTENT!)).toMatchObject({ model: 'a/b', update: 'disable', snapshots: false, share: 'disabled' });
    expect(said.join('\n')).toContain('https://box.test/auth/connect/CODE');
    expect(said.join('\n')).not.toContain((await findServer(at))!.password);
  });

  it('interrupts the session when told to abort, and keeps the server', async () => {
    const at = project();
    const stop = new AbortController();
    const going = run(at, 'hang', {}, { signal: stop.signal });
    await until(() => going.types().includes('step_start'));
    stop.abort();
    expect(await going.done).toMatchObject({ failure: 'stopped' });
    expect(json(join(at.root, 'state.json')).sessions[going.session()].messages.at(-1).outcome).toBe('interrupted');
    expect(await findServer(at)).toBeDefined();
  });

  it('interrupts the session even when Ctrl-C ends the runner at once', async () => {
    const at = project();
    const request = { cwd: at.root, prompt: 'slow', model: { id: 'mock/m1' }, effort: 'default', schemaPath: '', live: { gitDir: at.gitDir, root: at.root, ticket: 'T-1', title: 'Add a sample', questionMs: 60_000 } };
    // As `factory run` does: a tick after the signal it sends itself the same one, with nothing left to catch it.
    const script = `const { runLive } = await import(${JSON.stringify(new URL('../src/live/run.ts', import.meta.url).href)});
      process.once('SIGINT', () => setImmediate(() => { process.removeAllListeners('SIGINT'); process.kill(process.pid, 'SIGINT'); }));
      await runLive(${JSON.stringify(request)}, { providerID: 'mock', id: 'm1' }, ({ type }) => console.log(type));`;
    const runner = spawn(process.execPath, ['--input-type=module', '-e', script], { env: at.env, stdio: ['ignore', 'pipe', 'inherit'] });
    await once(runner.stdout, 'data');
    runner.kill('SIGINT');
    expect(await once(runner, 'exit')).toEqual([null, 'SIGINT']);
    const last = () => (Object.values(json(join(at.root, 'state.json')).sessions)[0] as { messages: { outcome?: string }[] }).messages.at(-1)!.outcome;
    for (const end = Date.now() + 5_000; last() === undefined && Date.now() < end;) await sleep(50);
    expect(last()).toBe('interrupted');
  });
});
