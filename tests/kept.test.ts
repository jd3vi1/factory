/** What the simple view asks for is tried again until an agent is at work, and never after that. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startUi, type Ui } from '../src/ui/server.ts';
import { uiState } from '../src/state/state.ts';
import { KeptRuns, type KeptView } from '../src/ui/kept.ts';
import { locksDir } from '../src/lock/runner.ts';
import { readTicket } from '../src/tickets/store.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const SLOW = { timeout: 45_000, interval: 100 };
let repo: Repo;
let ui: Ui | undefined;
afterEach(async () => {
  // A run goes on without its board, and writes where the next line deletes.
  await expect.poll(() => ui!.jobs.running(), SLOW).toBe(0);
  await ui?.close();
  ui = undefined;
  repo.done();
});

const FILES = { '.gitignore': '.cache/\n.claude/\ntold.txt\n' };
const LATER = { release: { when: 'after-merge' } };
const serve = async (keptPauses = [100]) => { ui = await startUi(repo.context(), { port: 0, keptPauses }); };
async function post(body: object) {
  const at = `http://127.0.0.1:${ui!.port}`;
  const response = await fetch(`${at}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: at, 'X-Factory-Key': ui!.key! }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as { message?: string; error?: string } };
}
const kept = async () => (await (await fetch(`http://127.0.0.1:${ui!.port}/api/today`)).json() as { kept: KeptView[] }).kept;
const card = () => uiState(repo.context()).tickets.find(({ id }) => id === 'T-001')!;
const make = { action: 'run', ids: ['T-001'], parallel: 1, keep: true };

describe('work asked for in the simple view', () => {
  it('starts by itself once nothing is in the way, also after the board started again, and is told of once', async () => {
    const teller = "require('node:fs').appendFileSync('told.txt', process.env.FACTORY_EVENT_TITLE + '\\n')";
    repo = tempRepo({ remote: false, files: FILES, config: { ...LATER, git: { mode: 'local' }, notify: { run: [process.execPath, '-e', teller] } } });
    repo.ticket(1);
    repo.plan({ 'T-001': [{ write: { 'one.txt': '1' } }] });
    // Something a run refuses to start over.
    repo.write('stray.txt', 'left here');
    await serve();
    expect(await post(make)).toMatchObject({ status: 200 });
    await expect.poll(async () => (await kept())[0], SLOW).toMatchObject({ id: 'T-001', why: expect.stringContaining('stray.txt') as string, told: true });
    await ui!.close();
    await serve();
    expect(await kept()).toHaveLength(1);
    repo.commit('no longer in the way');
    await expect.poll(() => card().needs?.kind, SLOW).toBe('merge');
    await expect.poll(kept, SLOW).toEqual([]);
    expect(card().attempts).toBe(1);
    expect(repo.read('told.txt')).toBe('T-001: could not start\n');
  });

  it('is not tried again once an agent has been at work, whatever came of it', async () => {
    repo = tempRepo({ remote: false, files: FILES, config: { ...LATER, git: { mode: 'local' } } });
    repo.ticket(1);
    repo.plan({ 'T-001': [{ status: 'blocked', handoff: 'No.' }, { write: { 'one.txt': '1' } }] });
    await serve([10]);
    await post(make);
    await expect.poll(() => card().stopped?.kind, SLOW).toBe('stopped');
    await expect.poll(() => repo.read('.cache/ticket-runs/ui/kept.json'), SLOW).toBe('[]');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(card().attempts).toBe(1);
    expect(ui!.jobs.list(repo.context())).toHaveLength(1);
  });

  it('is not started again when a person had it stopped before an agent began', async () => {
    repo = tempRepo({ remote: false, files: FILES });
    repo.ticket(1);
    ui = await startUi(repo.context(), { port: 0 });
    const ctx = repo.context(), ticket = readTicket(ctx, 'T-001');
    /** A run that fails at once; `stopped` as `factory stop` leaves it. */
    const starts = async (stopped: boolean) => {
      let count = 0;
      const runs = new KeptRuns({ ctx: () => ctx, output: () => 'Not finished', pauses: [20],
        start: () => {
          if (stopped) {
            mkdirSync(locksDir(ctx), { recursive: true });
            writeFileSync(join(locksDir(ctx), 'ticket-T-001.stopped'), new Date().toISOString());
          }
          return ++count;
        },
        state: () => uiState(ctx, [{ id: count, kind: 'run', ids: ['T-001'], command: '', startedAt: '', state: 'failed', last: null }]) });
      runs.add(ticket);
      await new Promise((resolve) => setTimeout(resolve, 800));
      runs.close();
      return count;
    };
    expect(await starts(false)).toBeGreaterThan(1);
    // An earlier stop says nothing about a run asked for since.
    expect(await starts(true)).toBe(1);
    expect(await starts(false)).toBeGreaterThan(1);
  });

  it('can be let go of, and a run from the detailed view is not tried again', async () => {
    repo = tempRepo({ remote: false, files: FILES, config: { ...LATER, git: { mode: 'local' } } });
    repo.ticket(1);
    repo.write('stray.txt', 'left here');
    await serve();
    await post({ ...make, keep: undefined });
    await expect.poll(() => ui!.jobs.list(repo.context())[0]!.state, SLOW).toBe('failed');
    expect(await kept()).toEqual([]);
    await post(make);
    await expect.poll(async () => (await kept()).length, SLOW).toBe(1);
    expect((await post({ action: 'forget', id: 'T-001' })).status).toBe(200);
    expect(await kept()).toEqual([]);
    expect((await post({ action: 'forget', id: 'T-001' })).status).toBe(409);
  });

  it('builds the ticket that was meant when its number was taken elsewhere', async () => {
    repo = tempRepo({ files: FILES, config: { ...LATER, git: { mode: 'local' } } });
    const other = join(repo.root, 'other');
    const ticket = (name: string, dir?: string) => {
      repo.write(`docs/tickets/T-001-${name}.json`, JSON.stringify({ id: 'T-001', title: name, type: 'feature', status: 'ready', priority: 'P2', epic: 'Sample', created: '2026-01-01', what: name, criteria: [{ checked: false, text: 'Done.' }], recommended: { agent: 'stub', model: 'echo', why: 'Tests.' } }, null, 2), dir);
      repo.commit(name, dir);
    };
    repo.sh(repo.root, 'clone', '--quiet', repo.origin, other);
    ticket('theirs', other);
    repo.sh(other, 'push', '--quiet', 'origin', 'main');
    ticket('mine');
    repo.plan({ 'T-002': [{ write: { 'mine.txt': '1' } }] });
    await serve();
    await post(make);
    const all = () => uiState(repo.context()).tickets.map(({ id, title, attempts }) => [id, title, attempts]);
    await expect.poll(all, SLOW).toEqual([['T-001', 'theirs', 0], ['T-002', 'mine', 1]]);
  });

  it('a wish is written out again when the agent gave nothing usable', async () => {
    repo = tempRepo({ remote: false, files: FILES, config: { git: { mode: 'local' } } });
    await serve();
    ui!.jobs.pauses = [50, 50];
    // An agent that is not there fails each time.
    const { id } = ui!.jobs.command(repo.context(), 'draft', ['draft', '--agent=nobody', '--', 'A wish'], [], true);
    await expect.poll(() => ui!.jobs.list(repo.context())[0]!.state, SLOW).toBe('failed');
    expect(ui!.jobs.output(repo.context(), id)!.match(/✖|nobody/g)!.length).toBeGreaterThanOrEqual(3);
  });
});
