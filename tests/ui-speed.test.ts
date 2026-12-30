import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepared } from '../src/git/prepared.ts';
import { checkEvents } from '../src/notify/events.ts';
import { uiState } from '../src/state/state.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

/** Every Git process started while looking. Counted rather than timed: a busy machine does not change it. */
const git = vi.hoisted(() => ({ started: 0 }));
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const counting = <T extends (...args: never[]) => unknown>(run: T) => ((...args: Parameters<T>) => {
    if ((args as unknown[])[0] === 'git') git.started++;
    return run(...args);
  }) as unknown as T;
  return { ...real, execFileSync: counting(real.execFileSync), execFile: counting(real.execFile) };
});

/** Holds the first read-ahead back, so that something can happen while a look is under way. */
const ahead = vi.hoisted(() => ({ looks: 0, hold: undefined as Promise<void> | undefined }));
vi.mock('../src/git/prepared.ts', async (original) => {
  const real = await original<typeof import('../src/git/prepared.ts')>();
  return {
    prepared: async (...args: Parameters<typeof real.prepared>) => {
      ahead.looks++;
      const hold = ahead.hold;
      ahead.hold = undefined;
      const ready = await real.prepared(...args);
      await hold;
      return ready;
    },
  };
});

let repo: Repo;
const open: Ui[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((ui) => ui.close()));
  repo.done();
});

function project(config: Record<string, unknown> = {}, remote = false): Repo {
  repo = tempRepo({ remote, config: { git: { mode: 'local' }, ...config }, files: { '.gitignore': '.factory/\n' } });
  return repo;
}
/** A ticket whose branch holds a record of its own, asking a question when `asks`. */
function onBranch(number: number, asks = false): string {
  const id = repo.ticket(number, { status: 'in-progress' });
  repo.git('switch', '--quiet', '-c', `stub/${id}`);
  const file = `docs/tickets/${id}-sample.json`;
  repo.write(file, JSON.stringify({ ...repo.readTicket(id), ...asks ? { status: 'needs-human', question: 'Which one?' } : { notes: [{ date: '2026-01-01', text: 'Begun.' }] } }));
  repo.git('commit', '--quiet', '-am', 'record');
  repo.git('switch', '--quiet', 'main');
  return id;
}
async function serve(): Promise<Ui> {
  const ui = await startUi(repo.context(), { port: 0 });
  open.push(ui);
  return ui;
}
const get = async <T>(ui: Ui, path: string) => (await fetch(`http://127.0.0.1:${ui.port}${path}`)).json() as Promise<T>;
const post = (ui: Ui, body: unknown) => fetch(`http://127.0.0.1:${ui.port}/api/action`, {
  method: 'POST', body: JSON.stringify(body),
  headers: { origin: `http://127.0.0.1:${ui.port}`, 'content-type': 'application/json', 'x-factory-key': ui.key! },
});
type Shown = { tickets: { id: string; title: string; status: string; notes: unknown[] }[] };
/** Longer than requests share a look. */
const later = () => new Promise((resolve) => setTimeout(resolve, 750));
const counted = async (work: () => unknown) => {
  git.started = 0;
  await work();
  return git.started;
};

describe('the Git processes of a look', () => {
  it('do not grow with the number of ticket branches', async () => {
    project();
    for (let number = 1; number <= 5; number++) onBranch(number);
    const context = repo.context();
    const look = async (ctx: typeof context) => uiState(await prepared(ctx));
    const cold = await counted(() => uiState(context));
    await look(context);
    const repeat = await counted(() => look(context));
    for (let number = 6; number <= 15; number++) onBranch(number);
    const more = repo.context();
    // The ten new records are read with one process, so a look that keeps nothing of them starts no more.
    expect(await counted(() => uiState(more))).toBe(cold);
    await look(more);
    expect(await counted(() => look(more))).toBe(repeat);
    expect(uiState(more).tickets).toHaveLength(15);
  });

  it('are all asked ahead, also for whether a finished branch may merge by itself', async () => {
    project({ git: { mode: 'merge' } }, true);
    const id = repo.ticket(1);
    repo.git('switch', '--quiet', '-c', `stub/${id}`);
    repo.write(`docs/tickets/${id}-sample.json`, JSON.stringify({ ...repo.readTicket(id), status: 'done' }));
    repo.write('factory.config.json', `${repo.read('factory.config.json')}\n`);
    repo.git('commit', '--quiet', '-am', 'done, with a change to the settings');
    repo.git('switch', '--quiet', 'main');
    const ready = await prepared(repo.context());
    let state: ReturnType<typeof uiState> | undefined;
    expect(await counted(() => { state = uiState(ready); })).toBe(0);
    expect(state!.tickets[0]!.needs).toMatchObject({ kind: 'merge' });
  });

  it('are shared by requests that come together', async () => {
    project();
    onBranch(1, true);
    const ui = await serve();
    await get(ui, '/api/state');
    await later();
    const one = await counted(() => get(ui, '/api/today'));
    await later();
    ahead.looks = 0;
    const five = await counted(() => Promise.all(['/api/today', '/api/tickets', '/api/state', '/api/ticket?id=T-001', '/api/today'].map((path) => get(ui, path))));
    expect(one).toBeGreaterThan(0);
    expect(five).toBe(one);
    expect(ahead.looks).toBe(1);
  });
});

describe('a change while a look is kept or under way', () => {
  it('refuses an action that an outside commit has overtaken', async () => {
    project();
    repo.ticket(1, { status: 'needs-human', question: 'Which one?' });
    const ui = await serve();
    expect((await get<Shown>(ui, '/api/state')).tickets[0]!.status).toBe('needs-human');
    repo.write('docs/tickets/T-001-sample.json', JSON.stringify({ ...repo.readTicket('T-001'), status: 'done', question: undefined }));
    repo.git('commit', '--quiet', '-am', 'settled outside');
    const response = await post(ui, { action: 'answer', id: 'T-001', text: 'The first.' });
    expect(response.status).toBe(409);
    expect(repo.readTicket('T-001').answer).toBeUndefined();
  });

  it('does not reuse a look begun before an action', async () => {
    project();
    repo.ticket(1);
    const ui = await serve();
    let release!: () => void;
    ahead.hold = new Promise((resolve) => { release = resolve; });
    ahead.looks = 0;
    const early = get<Shown>(ui, '/api/state');
    await vi.waitFor(() => expect(ahead.looks).toBe(1));
    expect((await post(ui, { action: 'note', id: 'T-001', text: 'Seen.' })).status).toBe(200);
    // Held back still: the request after the action has to begin a look of its own.
    expect((await get<Shown>(ui, '/api/state')).tickets[0]!.notes).toHaveLength(1);
    expect(ahead.looks).toBe(2);
    release();
    await early;
    expect((await get<Shown>(ui, '/api/state')).tickets[0]!.notes).toHaveLength(1);
  });
});

describe('what was committed outside', () => {
  it('is told of on the next look, a question included', async () => {
    const teller = "require('node:fs').appendFileSync('.factory-told', process.env.FACTORY_EVENT_TITLE + '\\n')";
    project({ notify: { on: ['question'], run: [process.execPath, '-e', teller] } });
    repo.ticket(1, { status: 'in-progress' });
    const context = repo.context();
    await checkEvents(context);
    repo.git('switch', '--quiet', '-c', 'stub/T-001');
    repo.write('docs/tickets/T-001-sample.json', JSON.stringify({ ...repo.readTicket('T-001'), status: 'needs-human', question: 'Which one?' }));
    repo.git('commit', '--quiet', '-am', 'asks');
    repo.git('switch', '--quiet', 'main');
    await checkEvents(context);
    expect(readFileSync(join(repo.dir, '.factory-told'), 'utf8')).toBe('T-001: a question for you\n');
  });

  it('finds pull request pages from one list of the remote branches', async () => {
    project({ git: { mode: 'pr' } }, true);
    for (const number of [1, 2]) {
      const id = repo.ticket(number);
      repo.git('switch', '--quiet', '-c', `stub/${id}`);
      repo.write(`docs/tickets/${id}-sample.json`, JSON.stringify({ ...repo.readTicket(id), status: 'done' }));
      repo.git('commit', '--quiet', '-am', 'done');
      repo.git('switch', '--quiet', 'main');
    }
    repo.git('push', '--quiet', 'origin', 'stub/T-001');
    // Never reached: the name only says which Git host it is.
    repo.git('remote', 'set-url', 'origin', 'git@example.com:owner/project.git');
    const context = repo.context();
    const asked: string[] = [];
    const state = uiState({ ...context, git: (...args) => { asked.push(args.join(' ')); return context.git(...args); } });
    expect(state.tickets.map((ticket) => ticket.needs && 'link' in ticket.needs ? ticket.needs.link?.url ?? null : undefined))
      .toEqual([expect.stringContaining('https://example.com/owner/project/compare/main...stub/T-001') as string, null]);
    expect(asked.filter((args) => args.startsWith('for-each-ref') && args.includes('refs/remotes'))).toEqual(['for-each-ref --format=%(refname) refs/remotes/origin']);
  });
});
