/** The stations beside parallel runs and release after the merge. */
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const review = { enabled: true, agent: 'stub/echo' };
const onMain = (r: Repo, id: string) => JSON.parse(r.git('show', `main:docs/tickets/${id}-sample.json`)) as { status: string; unreleased?: boolean; agentUsage: { outcome: string }[] };
const approvals = (r: Repo, id: string) => onMain(r, id).agentUsage.filter(({ outcome }) => outcome === 'Approved').length;
/** Ten lines, with those numbered in `changed` rewritten. */
const lines = (...changed: number[]) => Array.from({ length: 10 }, (_, n) => (changed.includes(n) ? `changed ${n}` : `line ${n}`)).join('\n') + '\n';

/** Two tickets built side by side from the same main, each changing its own line of one file. */
function twoEdits(second: number) {
  const r = make({ config: { review }, files: { 'shared.txt': lines() } });
  const ids = [r.ticket(1), r.ticket(2)];
  const reviews = [{}, { status: 'changes' as const, handoff: 'Look again.' }];
  r.plan({
    [ids[0]!]: [{ write: { 'shared.txt': lines(1) }, sleep: 1500 }],
    [ids[1]!]: [{ write: { 'shared.txt': lines(second) }, sleep: 1500 }],
    [`${ids[0]}:review`]: reviews,
    [`${ids[1]}:review`]: reviews,
  });
  return { r, ids };
}

describe.concurrent('stations in parallel runs', () => {
  it('waits for a person without stopping the others, and runs the dependents after the answer', { timeout: 120_000 }, async () => {
    const r = make();
    const ids = [r.ticket(1), r.ticket(2), r.ticket(3, { dependsOn: ['T-001'] })];
    r.plan({
      'T-001': [{ status: 'blocked', question: 'Which colour?' }, { write: { 'one.txt': 'blue' } }],
      'T-002': [{ write: { 'two.txt': 'x' } }],
      'T-003': [{ write: { 'three.txt': 'x' } }],
    });
    const first = await r.cli(['run', '--parallel', '2']);
    expect(first.status, first.out).toBe(2);
    expect(first.out).toContain('T-001  needs you: Which colour?');
    expect(first.out).toContain('T-002  released');
    expect(first.out).toContain('T-003  not run: waits on T-001');
    expect((await r.cli(['answer', ids[0]!, 'Blue'])).status).toBe(0);
    const second = await r.cli(['run', '--parallel', '2']);
    expect(second.status, second.out).toBe(0);
    expect(ids.map((id) => onMain(r, id).status)).toEqual(['done', 'done', 'done']);
  });

  it('keeps an approval over a rebase that leaves the diff the same', { timeout: 120_000 }, async () => {
    const { r, ids } = twoEdits(8);
    const run = await r.cli(['run', '--parallel', '2']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('moved while');
    expect(run.out).not.toContain('reviewing it again');
    expect(ids.map((id) => approvals(r, id))).toEqual([1, 1]);
    expect(r.git('show', 'main:shared.txt')).toBe(lines(1, 8).trim());
  });

  it('reviews again when the rebase changed what the diff sits in, and holds back what is rejected', { timeout: 120_000 }, async () => {
    const { r } = twoEdits(3);
    const run = await r.cli(['run', '--parallel', '2']);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('reviewing it again');
    expect(run.out).toContain('Look again.');
    expect([lines(1).trim(), lines(3).trim()]).toContain(r.git('show', 'main:shared.txt'));
  });
});

describe.concurrent('stations with release after the merge', () => {
  const release = { when: 'after-merge' };

  it('plans, is answered, is reviewed and leaves the release to factory release', { timeout: 120_000 }, async () => {
    const r = make({ config: { release, review, plan: { approval: true } } });
    const id = r.ticket(1);
    r.plan({ [`${id}:plan`]: [{ handoff: 'Write one.txt.' }], [id]: [{ status: 'blocked', question: 'Which?' }, { write: { 'one.txt': '1' } }], [`${id}:review`]: [{}] });
    expect((await r.cli(['run', '--once'])).status).toBe(0);
    expect((await r.cli(['accept', id])).status).toBe(0);
    expect((await r.cli(['run', '--once'])).out).toContain('needs you: Which?');
    expect((await r.cli(['answer', id, 'That one.'])).status).toBe(0);
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(onMain(r, id)).toMatchObject({ status: 'done', unreleased: true });
    const released = await r.cli(['release']);
    expect(released.out).toContain('Released T-001 as 1.0.1');
    expect(onMain(r, id).unreleased).toBeUndefined();
  });

  it('still keeps a protected change off main', async () => {
    const r = make({ config: { release } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'eslint.config.js': 'export default [];' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Protected paths changed');
    expect(r.git('ls-tree', '--name-only', 'main')).not.toContain('eslint.config.js');
    expect(r.git('log', '--all', '--format=%s', '-3')).toContain('Sample 1');
  });
});
