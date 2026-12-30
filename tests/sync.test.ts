/** `factory sync` and the board's button for it: main as it is on the remote, without losing anything here. */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lockCheckout } from '../src/lock/runner.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

let repo: Repo;
let ui: Ui | undefined;
afterEach(async () => {
  await ui?.close();
  ui = undefined;
  repo.done();
});

const other = () => join(repo.root, 'other');
/** A project with one ticket, and a second clone of it. */
function make(options: RepoOptions = {}): void {
  repo = tempRepo({ files: { '.gitignore': '.factory/\n.cache/\n.claude/\n' }, ...options });
  repo.ticket(1);
  repo.tickets('list');
  repo.commit('first');
  repo.git('push', '--quiet', 'origin', 'main');
  repo.sh(repo.root, 'clone', '--quiet', repo.origin, other());
  repo.identify(other());
}
const FILE = 'docs/tickets/T-001-sample.json';
const change = (fields: object, dir = repo.dir) => repo.write(FILE, `${JSON.stringify({ ...JSON.parse(repo.read(FILE, dir)) as object, ...fields }, null, 2)}\n`, dir);
/** Someone else closes the ticket and pushes. */
function closedElsewhere(): void {
  change({ status: 'done' }, other());
  repo.commit('closed', other());
  repo.sh(other(), 'push', '--quiet', 'origin', 'main');
}
const tips = () => [repo.git('rev-parse', 'main'), repo.sh(repo.origin, 'rev-parse', 'main')];

describe('factory sync', () => {
  it('brings in what changed elsewhere, and says when there is nothing new', async () => {
    make();
    const none = await repo.cli(['sync']);
    expect([none.status, none.out]).toEqual([0, expect.stringContaining('main already has everything on origin.')]);
    closedElsewhere();
    const done = await repo.cli(['sync']);
    expect([done.status, done.out]).toEqual([0, expect.stringContaining('Fast-forwarded main by 1 commit from origin.')]);
    expect(repo.readTicket('T-001')).toMatchObject({ status: 'done' });
  });

  it('keeps ticket edits made here, and pushes nothing', async () => {
    make();
    closedElsewhere();
    change({ priority: 'P3' });
    const before = repo.sh(repo.origin, 'rev-parse', 'main');
    const done = await repo.cli(['sync']);
    expect(done.status, done.out).toBe(0);
    expect(repo.readTicket('T-001')).toMatchObject({ status: 'done', priority: 'P3' });
    expect(repo.git('status', '--porcelain')).toBe('');
    expect(tips()[1]).toBe(before);
  });

  it('stops on other uncommitted changes, but not on files Git does not track', async () => {
    make();
    closedElsewhere();
    repo.write('check.mjs', '// mine\n');
    repo.write('loose.txt', 'mine');
    const before = tips();
    const stopped = await repo.cli(['sync']);
    expect([stopped.status, stopped.out]).toEqual([1, expect.stringMatching(/Nothing was synced[^]*check\.mjs[^]*sync again/)]);
    expect(stopped.out).not.toContain('loose.txt');
    expect([tips(), repo.read('check.mjs')]).toEqual([before, '// mine\n']);
    repo.git('add', 'check.mjs');
    repo.git('commit', '--quiet', '-m', 'mine');
    expect((await repo.cli(['sync'])).status).toBe(0);
    expect([repo.read('check.mjs'), repo.read('loose.txt'), repo.readTicket('T-001').status]).toEqual(['// mine\n', 'mine', 'done']);
  });

  it('leaves main alone during an unfinished merge, a run in its checkout, or when the remote is away', async () => {
    make();
    closedElsewhere();
    const before = tips();
    const lock = lockCheckout(repo.context());
    const taken = await repo.cli(['sync']);
    lock.release();
    expect([taken.status, taken.out]).toEqual([4, expect.stringContaining('A run is working in the checkout of main')]);

    const merging = join(repo.dir, '.git/MERGE_HEAD');
    repo.write(merging.slice(repo.dir.length + 1), `${before[0]}\n`);
    change({ priority: 'P3' });
    const busy = await repo.cli(['sync']);
    expect([busy.status, busy.out]).toEqual([1, expect.stringContaining('MERGE_HEAD')]);
    repo.git('merge', '--quit');
    repo.git('checkout', '--quiet', '--', FILE);
    expect(tips()).toEqual(before);

    repo.git('remote', 'set-url', 'origin', join(repo.root, 'gone.git'));
    const away = await repo.cli(['sync']);
    expect([away.status, away.out]).toEqual([1, expect.stringContaining('git fetch origin main')]);
    expect(repo.git('rev-parse', 'main')).toBe(before[0]);
  });

  it('says how to add a remote when there is none', async () => {
    repo = tempRepo({ remote: false });
    const none = await repo.cli(['sync']);
    expect([none.status, none.out]).toEqual([1, expect.stringContaining('git remote add origin <url>')]);
  });

  it('updates main when it is checked out nowhere, and leaves the checkout where it is', async () => {
    make();
    closedElsewhere();
    repo.git('switch', '--quiet', '-c', 'elsewhere');
    const done = await repo.cli(['sync']);
    expect(done.status, done.out).toBe(0);
    expect(tips()[0]).toBe(tips()[1]);
    expect(repo.git('branch', '--show-current')).toBe('elsewhere');
  });
});

describe('ui sync', () => {
  it('starts the same command, and then shows the ticket as it is on the remote', async () => {
    make();
    closedElsewhere();
    ui = await startUi(repo.context(), { port: 0 });
    const origin = `http://127.0.0.1:${ui.port}`;
    const get = async <T>(path: string) => await (await fetch(origin + path)).json() as T;
    expect(await get('/api/commands')).toMatchObject({ remote: 'origin' });
    const response = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui.key! }, body: JSON.stringify({ action: 'sync' }) });
    const said = await response.json() as { job: number };
    expect([response.status, said]).toEqual([200, expect.objectContaining({ message: 'Bringing in what is new on origin.' })]);
    await expect.poll(() => ui!.jobs.list(repo.context()).find(({ id }) => id === said.job)?.state, { timeout: 45_000, interval: 100 }).toBe('finished');
    expect(ui.jobs.list(repo.context())[0]).toMatchObject({ command: 'factory sync', last: expect.stringContaining('Fast-forwarded main') as string });
    await expect.poll(async () => (await get<{ status: string }>('/api/ticket?id=T-001')).status, { timeout: 10_000, interval: 200 }).toBe('done');
  });
});
