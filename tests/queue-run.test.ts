/** Tickets chosen together run as a queue: one that waits for another of them starts when that one is in main. */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { uiBoard, uiState } from '../src/state/state.ts';
import type { JobView } from '../src/state/types.ts';
import { runnableTogether } from '../src/tickets/allowed.ts';
import { row } from '../src/ui/views.ts';
import { writeStatus } from '../src/runner-status/status.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let r: Repo;
afterEach(() => r.done());
function chain(mode = 'merge') {
  r = tempRepo({ remote: false, files: { '.gitignore': '.cache/\n.claude/\n.factory/\n' }, config: { git: { mode } } });
  const one = r.ticket(1), two = r.ticket(2, { dependsOn: [one] }), three = r.ticket(3, { dependsOn: [two] });
  return [one, two, three] as const;
}

describe('tickets that wait for each other', () => {
  it('are taken together, and refused without what they wait for', () => {
    const [one, two, three] = chain();
    const ctx = r.context(), board = uiBoard(ctx, []);
    expect(uiState(ctx).tickets.map(({ can }) => can.filter((what) => what === 'run' || what === 'queue'))).toEqual([['run'], ['queue'], ['queue']]);
    expect(() => runnableTogether(ctx, board, [three, one, two])).not.toThrow();
    expect(() => runnableTogether(ctx, board, [one, three])).toThrow(`${three} waits for ${two}. Run it along with ${three}`);
    expect(() => runnableTogether(ctx, board, [two])).toThrow(`waits for ${one}`);
  });

  it('are not, where a person merges', () => {
    const [one, two] = chain('pr');
    const ctx = r.context();
    expect(() => runnableTogether(ctx, uiBoard(ctx, []), [one, two])).toThrow('no longer applies');
  });

  it('run to the end, in the order they need', { timeout: 60_000 }, async () => {
    const [one, two, three] = chain();
    r.plan(Object.fromEntries([one, two, three].map((id) => [id, [{ write: { [`${id}.txt`]: id } }]])));
    const run = await r.cli(['run', three, two, one, '--parallel', '2']);
    expect(run.status, run.out).toBe(0);
    expect(r.git('log', '--reverse', '--format=%s', '--no-merges', '--grep', 'Sample').split('\n').map((line) => /Sample \d/.exec(line)?.[0])).toEqual(['Sample 1', 'Sample 2', 'Sample 3']);
  });

  it('show as queued, and are free again when the run is done with them', () => {
    const [one, two, three] = chain();
    const ctx = r.context();
    const job: JobView = { id: 1, kind: 'run', ids: [one, two, three], command: 'run', startedAt: '2026-01-01T10:00:00.000Z', state: 'running', last: null };
    writeStatus(join(r.dir, ctx.config.paths.runs, one), { ticket: one, provider: 'stub', model: 'echo', pid: process.pid, startedAt: '2026-01-01T10:01:00.000Z', lastOutputAt: '2026-01-01T10:02:00.000Z', phase: 'stopped', branch: `stub/${one}`, worktree: r.dir });
    const state = uiState(ctx, [job]);
    const [first, second] = state.tickets.map((ticket) => row(state, ticket));
    expect(first).toMatchObject({ live: null, can: expect.arrayContaining(['run']) as string[] });
    expect(second).toMatchObject({ live: 'starting', queued: true, waitingOn: [one] });
  });
});
