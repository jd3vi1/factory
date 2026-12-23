/** The board in pieces: what the first screen gets, and the ticket list sent as changes. */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeStatus } from '../src/runner-status/status.ts';
import { startUi, type Ui } from '../src/ui/server.ts';
import { uiState } from '../src/ui/state.ts';
import { row, today, type Row } from '../src/ui/views.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo, ui: Ui | undefined;
afterEach(async () => { await ui?.close(); ui = undefined; repo.done(); });
const attempt = (startedAt: string) => ({
  startedAt, provider: 'stub', agent: 'stub', model: 'echo', effort: 'low', outcome: 'Check passed',
  seconds: 30, promptBytes: 10, tokens: null, cost: { amount: 1, unit: 'usd', source: 'reported', basis: 'test' },
});
function project(config = {}) {
  repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, ...config }, files: { '.gitignore': '.factory/\n' } });
}
const ask = async <T>(path: string) => (await (await fetch(`http://127.0.0.1:${ui!.port}${path}`)).json()) as T;

describe('the first screen', () => {
  it('has in full only what needs a person, and counts for the rest', () => {
    project();
    const long = 'A long description. '.repeat(50);
    repo.ticket(1, { status: 'needs-human', question: 'Which one?', what: long });
    repo.ticket(2, { what: long, epic: 'Checkout' });
    repo.ticket(3, { status: 'done', agentUsage: [attempt('2026-01-02T09:00:00Z')] });
    repo.ticket(4, { status: 'done', agentUsage: [attempt('2025-12-20T09:00:00Z')] });
    repo.ticket(5, { status: 'backlog', draft: true });
    repo.ticket(6, { status: 'wontfix' });
    repo.ticket(7);
    writeStatus(join(repo.dir, repo.context().config.paths.runs, 'T-007'), {
      ticket: 'T-007', provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-02T10:00:00.000Z', lastOutputAt: '2026-01-02T10:01:00.000Z', phase: 'gate', branch: 'stub/T-007', worktree: repo.dir,
    });
    const view = today(uiState(repo.context()), Date.parse('2026-01-02T12:00:00Z'));
    expect(view.counts).toEqual({ needs: 1, building: 1, next: 1, later: 1, finished: 2, against: 1 });
    expect(view.needs).toMatchObject([{ id: 'T-001', needs: { kind: 'answer', question: 'Which one?' } }]);
    expect(view.next.map(({ id }) => id)).toEqual(['T-002']);
    expect(view.drafts).toEqual([{ id: 'T-005', title: 'Sample 5' }]);
    expect(view.recent.map(({ id }) => id)).toEqual(['T-003']);
    expect(view.runs).toMatchObject([{ ticket: 'T-007', title: 'Sample 7' }]);
    expect(view.epics).toEqual(['Checkout', 'Sample']);
    expect(JSON.stringify(view)).not.toContain('A long description');
    expect(view).not.toHaveProperty('tickets');
  });

  it('places each ticket on its way from written to released', () => {
    project();
    repo.ticket(1);
    repo.ticket(2, { agentUsage: [attempt('2026-01-02T09:00:00Z')] });
    repo.ticket(3, { status: 'done' });
    repo.git('switch', '--quiet', '-c', 'stub/T-001');
    repo.write('docs/tickets/T-001-sample.json', repo.read('docs/tickets/T-001-sample.json').replace('"ready"', '"done"'));
    repo.commit('finished');
    repo.git('switch', '--quiet', 'main');
    const state = uiState(repo.context());
    expect(state.tickets.map((ticket) => { const { id, step, group } = row(state, ticket); return [id, step, group]; })).toEqual([['T-001', 4, 'needs'], ['T-002', 2, 'next'], ['T-003', 5, 'finished']]);
    expect(today(state).unreleased).toEqual([{ id: 'T-001', title: 'Sample 1', merged: false, link: null }]);
  });
});

describe('the ticket list', () => {
  type List = { mark: string; all: boolean; rows: Row[]; gone?: string[] };

  it('is sent once, then only what changed', async () => {
    project();
    for (const n of [1, 2, 3]) repo.ticket(n);
    ui = await startUi(repo.context(), { port: 0 });
    const first = await ask<List>('/api/tickets');
    expect([first.all, first.rows.map(({ id }) => id)]).toEqual([true, ['T-001', 'T-002', 'T-003']]);
    expect(await ask<List>(`/api/tickets?have=${first.mark}`)).toEqual({ mark: first.mark, all: false, rows: [], gone: [] });
    repo.write('docs/tickets/T-002-sample.json', repo.read('docs/tickets/T-002-sample.json').replace('Sample 2', 'Better'));
    repo.git('rm', '--quiet', 'docs/tickets/T-003-sample.json');
    await new Promise((resolve) => setTimeout(resolve, 800));
    const next = await ask<List>(`/api/tickets?have=${first.mark}`);
    expect(next).toMatchObject({ all: false, rows: [{ id: 'T-002', title: 'Better' }], gone: ['T-003'] });
    // A list this server never gave, as after a restart.
    expect((await ask<List>('/api/tickets?have=other')).rows).toHaveLength(2);
  });

  it('leaves the long parts to the ticket itself', async () => {
    project();
    repo.ticket(1, { what: 'The whole story.' });
    ui = await startUi(repo.context(), { port: 0 });
    expect(JSON.stringify(await ask('/api/tickets'))).not.toContain('The whole story');
    expect(await ask('/api/ticket?id=T-001')).toMatchObject({ id: 'T-001', what: 'The whole story.', group: 'next', step: 1, can: expect.arrayContaining(['run', 'edit']) as string[] });
    expect((await fetch(`http://127.0.0.1:${ui.port}/api/ticket?id=T-009`)).status).toBe(404);
  });

  it('follows a change of the settings without a restart, and keeps the last good ones', async () => {
    project();
    ui = await startUi(repo.context(), { port: 0 });
    const config = JSON.parse(repo.read('factory.config.json')) as { project: object };
    repo.write('factory.config.json', JSON.stringify({ ...config, project: { ...config.project, name: 'Renamed' } }));
    expect(await ask('/api/today')).toMatchObject({ project: 'Renamed' });
    repo.write('factory.config.json', '{');
    expect(await ask('/api/today')).toMatchObject({ project: 'Renamed' });
  });
});
