import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notifyCommand } from '../src/cli/notify.ts';
import { checkEvents } from '../src/notify/events.ts';
import { checkLimits, limitChanges, type Seen } from '../src/notify/limits.ts';
import { notifies, send, wanted } from '../src/notify/send.ts';
import { writeStatus } from '../src/runner-status/status.ts';
import { Agents, type AgentView } from '../src/usage/agents.ts';
import { startUi } from '../src/ui/server.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const NOW = Date.parse('2026-01-01T10:00:00Z');
const at = (minutes: number) => NOW / 1000 + minutes * 60;
const view = (windows: [string, number, number | null][], over: Partial<AgentView> = {}): AgentView => ({
  id: 'claude', name: 'Claude Code', state: 'ready', from: 'live', capturedAt: new Date(NOW).toISOString(),
  windows: windows.map(([name, usedPercent, resetsAt]) => ({ name, usedPercent, resetsAt })), ...over,
});
const seen = (resetsAt: number | null, key = 'claude'): Seen => ({ [key]: { since: '2026-01-01T09:00:00.000Z', resetsAt } });
const events = (...args: Parameters<typeof limitChanges>) => limitChanges(...args).map(({ key, notice }) => [key, notice?.event]);

describe('limit changes', () => {
  it('tells once that an agent is out, with the reset that counts', () => {
    const agents = [view([['5h', 100, at(135)], ['weekly', 40, at(5000)]])];
    const [change] = limitChanges({}, agents, 95, NOW);
    expect(change!.notice).toMatchObject({ event: 'limit-reached', agent: 'claude', resetsAt: at(135), title: 'Claude Code is out of usage',
      message: 'The 5h limit is at 100%, so its tickets wait. It resets in 2h 15m (2026-01-01 12:15 UTC).' });
    expect(limitChanges({ claude: change!.next! }, agents, 95, NOW)).toEqual([]);
    expect(limitChanges({}, [view([['5h', 96, at(10)], ['weekly', 97, at(3000)]])], 95, NOW)[0]!.notice)
      .toMatchObject({ title: 'Claude Code is nearly out of usage', resetsAt: at(3000), message: expect.stringContaining('5h limit and weekly limit are at up to 97%') as string });
    expect(limitChanges({}, [view([['5h', 100, null]])], 95, NOW)[0]!.notice!.message).toContain('did not say when');
  });

  it('follows stopAt, and still tells at 100% when runs are never held back', () => {
    expect(events({}, [view([['5h', 94, at(10)]])], 95, NOW)).toEqual([]);
    expect(events({}, [view([['5h', 99, at(10)]])], 200, NOW)).toEqual([]);
    expect(events({}, [view([['5h', 100, at(10)]])], 200, NOW)).toEqual([['claude', 'limit-reached']]);
  });

  it('tells a limit for some models apart', () => {
    const agents = [view([['5h', 10, at(60)], ['weekly opus', 100, at(900)]])];
    expect(limitChanges({}, agents, 95, NOW).map(({ key, notice }) => [key, notice!.title])).toEqual([['claude opus', 'Claude Code (opus) is out of usage']]);
    expect(events(seen(at(900), 'claude opus'), agents, 95, NOW)).toEqual([]);
  });

  it('says it is over on a new reading or at the reset, and not for want of an answer', () => {
    expect(events(seen(at(60)), [view([['5h', 2, at(300)]])], 95, NOW)).toEqual([['claude', 'limit-reset']]);
    const silent = view([], { from: null, capturedAt: null, state: 'unknown' });
    expect(events(seen(at(60)), [silent], 95, NOW)).toEqual([]);
    expect(events(seen(null), [silent], 95, NOW)).toEqual([]);
    expect(events(seen(at(-1)), [silent], 95, NOW)).toEqual([['claude', 'limit-reset']]);
    const old = view([['5h', 2, at(300)]], { from: 'run', capturedAt: '2026-01-01T08:00:00.000Z' });
    expect(events(seen(at(60)), [old], 95, NOW)).toEqual([]);
  });

  it('notes a moved reset without telling again', () => {
    expect(limitChanges(seen(at(60)), [view([['5h', 100, at(90)]])], 95, NOW)).toEqual([{ key: 'claude', next: { since: '2026-01-01T09:00:00.000Z', resetsAt: at(90) } }]);
  });
});

describe('sending', () => {
  let repo: Repo;
  let server: Server | undefined;
  const got: { url: string; title: string; auth: string | undefined; body: string }[] = [];
  let status = 200;
  afterEach(() => {
    server?.close();
    server = undefined;
    got.length = 0;
    status = 200;
    repo.done();
  });

  /** A stand-in for ntfy on this computer. */
  async function ntfy(): Promise<string> {
    server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        got.push({ url: request.url!, title: String(request.headers.title), auth: request.headers.authorization, body });
        response.writeHead(status).end();
      });
    });
    await new Promise<void>((resolve) => { server!.listen(0, '127.0.0.1', resolve); });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/made-up-topic`;
  }
  function context(env: NodeJS.ProcessEnv = {}, config: Record<string, unknown> = {}) {
    repo = tempRepo({ remote: false, config });
    const ctx = repo.context();
    const lines: string[] = [];
    ctx.log = (line) => { lines.push(line); };
    ctx.env = { ...ctx.env, CODEX_BIN: '/no/such', AGY_BIN: '/no/such', CLAUDE_BIN: '/no/such', FACTORY_NTFY_URL: undefined, FACTORY_NTFY_TOKEN: undefined, ...env };
    return { ctx, lines };
  }
  /** What the stand-in for Claude Code answers. */
  function usage(ctx: ReturnType<typeof context>['ctx'], percent: number) {
    const file = join(repo.dir, 'claude');
    writeFileSync(file, `#!/bin/sh\necho '${JSON.stringify({ result: `Current session: ${percent}% used` })}'\n`);
    chmodSync(file, 0o755);
    ctx.env.CLAUDE_BIN = file;
  }

  it('is off by default, and says how to turn it on', async () => {
    const { ctx } = context();
    expect(notifies(ctx)).toBe(false);
    await expect(notifyCommand(ctx)).rejects.toThrow('Set FACTORY_NTFY_URL');
    const read = vi.spyOn(Agents.prototype, 'read');
    await (await startUi(ctx, { port: 0 })).close();
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('posts to ntfy with the token, and gives a command the same', async () => {
    const { ctx, lines } = context({ FACTORY_NTFY_URL: await ntfy(), FACTORY_NTFY_TOKEN: 'made-up' },
      { notify: { run: ['node', '-e', 'require("fs").writeFileSync("told", [process.env.FACTORY_EVENT, process.env.FACTORY_EVENT_TITLE].join("|"))'] } });
    expect(await notifyCommand(ctx)).toBe(0);
    expect(got).toMatchObject([{ url: '/made-up-topic', title: 'Factory notices work', auth: 'Bearer made-up' }]);
    expect(readFileSync(join(repo.dir, 'told'), 'utf8')).toBe('test|Factory notices work');
    expect(lines[0]).toContain('Sent.');
  });

  it('says what to check when it fails, without the address', async () => {
    const url = await ntfy();
    status = 403;
    const { ctx } = context({ FACTORY_NTFY_URL: url }, { notify: { run: ['node', '-e', 'process.exit(3)'] } });
    const notice = { event: 'test', title: 'x', message: 'y' } as const;
    expect(await send(ctx, notice)).toEqual({ sent: false, errors: ['ntfy answered 403. Check FACTORY_NTFY_URL and FACTORY_NTFY_TOKEN.', 'The "notify.run" command (node) failed with status 3. Try it with: factory notify'] });
    ctx.env.FACTORY_NTFY_URL = 'not an address/made-up-topic';
    const { errors } = await send(ctx, notice);
    expect(errors[0]).toContain('could not be reached');
    expect(errors[0]).not.toContain('made-up-topic');
  });

  it('tells each change once, tries a failed one again, and remembers across restarts', async () => {
    const { ctx, lines } = context({ FACTORY_NTFY_URL: await ntfy() });
    usage(ctx, 100);
    status = 500;
    await checkLimits(ctx, new Agents());
    expect(lines).toEqual(['Notice not sent: ntfy answered 500. Check FACTORY_NTFY_URL.']);
    status = 200;
    await checkLimits(ctx, new Agents());
    await checkLimits(ctx, new Agents());
    usage(ctx, 3);
    await checkLimits(ctx, new Agents());
    await checkLimits(ctx, new Agents());
    expect(got.map(({ title }) => title)).toEqual(['Claude Code is out of usage', 'Claude Code is out of usage', 'Claude Code can work again']);
  });

  it('believes a run that was stopped by a limit over the meters', async () => {
    const { ctx } = context({ FACTORY_NTFY_URL: await ntfy() });
    usage(ctx, 80);
    writeFileSync(join(repo.dir, '.git/factory-limits-claude.json'), JSON.stringify({ capturedAt: new Date().toISOString(), windows: [
      { name: 'limit', minutes: null, usedPercent: 100, resetsAt: Math.ceil(Date.now() / 1000) + 3600 }] }));
    await checkLimits(ctx, new Agents());
    expect(got).toMatchObject([{ title: 'Claude Code is out of usage', body: expect.stringContaining('The usage limit is at 100%') as string }]);
  });

  it('is watched by the board while it is up', async () => {
    const { ctx } = context({ FACTORY_NTFY_URL: await ntfy() });
    usage(ctx, 100);
    const ui = await startUi(ctx, { port: 0 });
    await vi.waitFor(() => expect(got).toHaveLength(1), { timeout: 10_000 });
    await vi.waitFor(() => expect(existsSync(join(repo.dir, '.git/factory-notified.json'))).toBe(true));
    await ui.close();
  });
});

describe('ticket notices', () => {
  let repo: Repo;
  afterEach(() => repo.done());
  /** A project whose notices are written to a file, one line each. */
  function listening(on?: string[]) {
    repo = tempRepo({ remote: false, files: { '.gitignore': '.factory/\n' }, config: {
      notify: { run: ['node', '-e', "require('node:fs').appendFileSync('.factory-told', process.env.FACTORY_EVENT + '|' + process.env.FACTORY_EVENT_TITLE + '|' + process.env.FACTORY_EVENT_MESSAGE.replace(/\\n/g, ' / ') + '\\n')"] },
    } });
    const ctx = repo.context();
    if (on) Object.assign(ctx.config.notify, { on });
    return ctx;
  }
  const told = () => (repo.exists('.factory-told') ? repo.read('.factory-told').trim().split('\n') : []);
  const failed = { startedAt: '2026-01-01T10:00:00Z', provider: 'stub', agent: 'stub', model: 'echo', effort: 'low', outcome: 'Check failed', seconds: 1, promptBytes: 1, tokens: null, cost: { amount: 0, unit: 'usd', source: 'reported', basis: 'test' } };

  it('are off unless asked for', async () => {
    const ctx = listening();
    repo.ticket(1, { status: 'needs-human', question: 'Which one?' });
    await checkEvents(ctx);
    expect(wanted(ctx)).toEqual(new Set(['limit']));
    expect(told()).toEqual([]);
  });

  it('are sent once for each event, with the ticket and none of its words', async () => {
    const ctx = listening(['question', 'checks', 'review', 'stopped']);
    repo.ticket(1);
    // What was there before the first look is old news.
    repo.ticket(2, { status: 'needs-human', question: 'An old one?' });
    await checkEvents(ctx);
    expect(told()).toEqual([]);

    repo.ticket(1, { status: 'needs-human', question: 'Secret question text?' });
    repo.ticket(3, { status: 'in-progress', agentUsage: [failed] });
    await checkEvents(ctx);
    await checkEvents(ctx);
    expect(told().sort()).toEqual([
      'checks-failed|T-003: checks failed|Sample 3 / The run stopped. The work so far is kept.',
      'question|T-001: a question for you|Sample 1 / It waits for you. Open the board.',
    ]);
  });

  it('tell of a question a run is waiting on, and of a run that broke off', async () => {
    const ctx = listening(['question', 'stopped']);
    repo.ticket(1);
    const running = (over: object) => writeStatus(join(repo.dir, ctx.config.paths.runs, 'T-001'), {
      ticket: 'T-001', provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z', lastOutputAt: '2026-01-01T10:00:00.000Z',
      phase: 'agent', branch: 'stub/T-001', worktree: repo.dir, live: { session: 'ses_invented' }, ...over,
    });
    running({ question: { id: 'q1', text: 'Secret?', options: [], askedAt: '2026-01-01T10:00:00.000Z' } });
    await checkEvents(ctx);
    await checkEvents(ctx);
    running({ pid: 2 ** 22 + 1 });
    await checkEvents(ctx);
    expect(told()).toEqual([
      'question|T-001: a question for you|Sample 1 / The run waits for your answer. Open the board.',
      'run-stopped|T-001: run stopped|Sample 1 / It ended without a word. The work so far is kept.',
    ]);
  });

  it('tell of a ticket created, started, moved and finished, each once', async () => {
    const ctx = listening(['created', 'started', 'finished', 'moved', 'waiting']);
    ctx.config.notify.run = ['node', '-e', "require('node:fs').appendFileSync('.factory-told', [process.env.FACTORY_EVENT, process.env.FACTORY_EVENT_TICKET, process.env.FACTORY_EVENT_STATUS].join('|') + '\\n')"];
    repo.ticket(1);
    await checkEvents(ctx);
    expect(told()).toEqual([]);

    const look = async () => { const before = told().length; await checkEvents(ctx); await checkEvents(ctx); return told().slice(before); };
    repo.ticket(2);
    expect(await look()).toEqual(['ticket-created|T-002|ready']);
    const running = (over: object) => writeStatus(join(repo.dir, ctx.config.paths.runs, 'T-001'), {
      ticket: 'T-001', provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z', lastOutputAt: '2026-01-01T10:00:00.000Z',
      phase: 'agent', branch: 'stub/T-001', worktree: repo.dir, ...over,
    });
    running({});
    expect(await look()).toEqual(['ticket-started|T-001|ready']);
    running({ limit: { resetsAt: 1_900_000_000, handover: true } });
    expect(await look()).toEqual([expect.stringContaining('run-waiting|T-001')]);
    running({ phase: 'finished' });
    repo.ticket(1, { status: 'done' });
    repo.ticket(2, { status: 'backlog' });
    expect((await look()).sort()).toEqual(['ticket-finished|T-001|done', 'ticket-moved|T-002|backlog']);

    // Off for a while: what happened meanwhile is not told later.
    Object.assign(ctx.config.notify, { on: ['question'] });
    await checkEvents(ctx);
    repo.ticket(3);
    Object.assign(ctx.config.notify, { on: ['created'] });
    expect(await look()).toEqual([]);
  });

  it('keeps a notice that could not be sent for the next look, without failing', async () => {
    const ctx = listening(['question']);
    repo.ticket(1);
    await checkEvents(ctx);
    repo.ticket(1, { status: 'needs-human', question: 'Which?' });
    const run = ctx.config.notify.run!;
    ctx.config.notify.run = ['node', '-e', 'process.exit(1)'];
    expect(await checkEvents(ctx)).toBe(false);
    ctx.config.notify.run = run;
    expect(await checkEvents(ctx)).toBe(true);
    expect(told()).toHaveLength(1);
  });
});
