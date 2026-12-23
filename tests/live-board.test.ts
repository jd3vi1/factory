/** A run that can be watched and answered from the board. The OpenCode server is stood in for: nothing is started. */
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { answerLive, openAddress } from '../src/live/run.ts';
import { writeStatus, type RunStatus } from '../src/runner-status/status.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

vi.mock('../src/live/run.ts', () => ({ answerLive: vi.fn(), openAddress: vi.fn() }));

let repo: Repo;
let ui: Ui | undefined;
afterEach(async () => {
  await ui?.close();
  ui = undefined;
  vi.resetAllMocks();
  repo.done();
});

const WEB = 'http://127.0.0.1:4799/session/ses_invented?auth=invented-sign-in';
const APP = 'opencode://session/ses_invented';
const question = { id: 'q1', text: 'Which colour?', options: [{ value: 'b', label: 'Blue' }], askedAt: '2026-01-01T10:00:30.000Z' };

function project(config: RepoOptions['config'] = {}): Repo {
  repo = tempRepo({ remote: false, config, files: { '.gitignore': '.factory/\n' } });
  repo.ticket(1);
  return repo;
}
const running = (over: Partial<RunStatus> = {}) => writeStatus(join(repo.dir, repo.context().config.paths.runs, 'T-001'), {
  ticket: 'T-001', provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:00:00.000Z',
  lastOutputAt: '2026-01-01T10:01:00.000Z', phase: 'agent', branch: 'stub/T-001', worktree: repo.dir, ...over,
});
/** A request as the proxy or this computer's own page sends it. */
async function post(body: object, origin = `http://127.0.0.1:${ui!.port}`) {
  const response = await fetch(`http://127.0.0.1:${ui!.port}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui!.key ?? '' }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as { message?: string; error?: string; address?: string } };
}
type Today = { counts: { needs: number; building: number }; needs: unknown[]; questions?: unknown[]; runs: Record<string, unknown>[] };
const look = async (path = '/api/today') => await (await fetch(`http://127.0.0.1:${ui!.port}${path}`, { headers: { 'x-factory-key': ui!.key ?? '' } })).text();
const today = async () => JSON.parse(await look()) as Today;

describe('live view on the board', () => {
  it('is offered only for a live run, and its address is in no state, only in the reply to the press', async () => {
    project();
    running();
    ui = await startUi(repo.context(), { port: 0 });
    expect((await today()).runs[0]).not.toHaveProperty('live');
    expect(await post({ action: 'live-open', ticket: 'T-001', to: 'web' })).toMatchObject({ status: 404 });

    running({ live: { session: 'ses_invented' } });
    vi.mocked(openAddress).mockResolvedValue({ web: WEB, app: APP });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await today()).runs[0]).toMatchObject({ live: true });
    expect(openAddress).not.toHaveBeenCalled();
    expect(await post({ action: 'live-open', ticket: 'T-001', to: 'web' })).toMatchObject({ status: 200, address: WEB });
    expect(await post({ action: 'live-open', ticket: 'T-001', to: 'app' })).toMatchObject({ status: 200, address: APP });
    for (const path of ['/api/today', '/api/state', '/api/ticket?id=T-001']) {
      expect(await look(path)).not.toMatch(/invented-sign-in|ses_invented/);
    }
    expect(ui.jobs.list(repo.context())).toEqual([]);
  });

  it('is refused on a read-only board', async () => {
    project();
    running({ live: { session: 'ses_invented' } });
    ui = await startUi(repo.context(), { port: 0, readOnly: true });
    expect(await post({ action: 'live-open', ticket: 'T-001', to: 'web' })).toMatchObject({ status: 403 });
    expect(openAddress).not.toHaveBeenCalled();
  });

  it('names the setting to fill in rather than sending another device to 127.0.0.1', async () => {
    project();
    running({ live: { session: 'ses_invented' } });
    ui = await startUi(repo.context(), { port: 0, allowHost: 'board.test' });
    const said = await post({ action: 'live-open', ticket: 'T-001', to: 'web' }, `http://127.0.0.1:${ui.port}`);
    expect(said).toMatchObject({ status: 409, error: expect.stringContaining('"agents": { "opencode": { "url"') as string });
    expect(openAddress).not.toHaveBeenCalled();
  });

  it('hands the configured address to the server', async () => {
    project({ agents: { opencode: { url: 'https://live.test:8443' } } });
    running({ live: { session: 'ses_invented' } });
    vi.mocked(openAddress).mockResolvedValue({ web: WEB, app: APP });
    ui = await startUi(repo.context(), { port: 0, allowHost: 'board.test' });
    expect(await post({ action: 'live-open', ticket: 'T-001', to: 'web' })).toMatchObject({ status: 200 });
    expect(openAddress).toHaveBeenCalledWith({ gitDir: join(repo.dir, '.git'), session: 'ses_invented', base: 'https://live.test:8443' });
  });
});

describe('live questions', () => {
  it('come first under what needs you, and are answered once', async () => {
    project();
    running({ live: { session: 'ses_invented' }, question });
    ui = await startUi(repo.context(), { port: 0 });
    const shown = await today();
    expect(shown).toMatchObject({ counts: { needs: 1, building: 1 }, needs: [], questions: [{ ticket: 'T-001', title: 'Sample 1', question }] });

    vi.mocked(answerLive).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const answer = { action: 'live-answer', ticket: 'T-001', question: 'q1', text: 'b' };
    expect(await post(answer)).toMatchObject({ status: 200, message: expect.stringContaining('Answered T-001') as string });
    expect(answerLive).toHaveBeenCalledWith({ gitDir: join(repo.dir, '.git'), session: 'ses_invented', question: 'q1', answer: 'b' });
    expect(await post(answer)).toMatchObject({ status: 200, message: expect.stringContaining('already settled') as string });
    // Another question has taken its place: the old answer is not sent to it.
    expect(await post({ ...answer, question: 'q0' })).toMatchObject({ message: expect.stringContaining('already settled') as string });
    expect(answerLive).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['its runner died', { pid: 2 ** 22 + 1 }],
    ['it ended waiting on the ticket', { phase: 'waiting for you' }],
  ])('are not asked once the run is over: %s', async (_name, over) => {
    project();
    running({ live: { session: 'ses_invented' }, question, ...over });
    ui = await startUi(repo.context(), { port: 0 });
    const shown = await today();
    expect(shown.questions).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain('Which colour?');
    expect(await post({ action: 'live-answer', ticket: 'T-001', question: 'q1', text: 'b' })).toMatchObject({ message: expect.stringContaining('already settled') as string });
    expect(answerLive).not.toHaveBeenCalled();
  });
});
