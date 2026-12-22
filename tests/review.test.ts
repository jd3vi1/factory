/** The review station in whole runs with the stub agent as builder and reviewer. */
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options: RepoOptions = {}) => {
  const repo = tempRepo({ ...options, config: { review: { enabled: true, agent: 'stub/echo' }, ...options.config } });
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const outcomes = (r: Repo) => r.readTicket('T-001').agentUsage?.map(({ outcome }) => outcome);
const worktrees = (r: Repo) => r.git('worktree', 'list').split('\n');

describe.concurrent('review', () => {
  it('sends changes back to the builder, then releases what it approves', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({
      [id]: [{ write: { 'feature.txt': 'first' }, handoff: 'SECRET-HANDOFF' }, { write: { 'feature.txt': 'second' } }],
      [`${id}:review`]: [{ status: 'changes', handoff: '- Say second.' }, {}],
    });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(outcomes(r)).toEqual(['Check passed', 'Changes requested', 'Check passed', 'Approved']);
    expect(r.git('show', 'main:feature.txt')).toBe('second');
    expect(r.read('.cache/ticket-runs/T-001/attempt-3.prompt.txt')).toContain('Say second.');
    const asked = r.read('.cache/ticket-runs/T-001/review-2.prompt.txt');
    expect(asked).toContain('It is done.');
    expect(asked).toContain('feature.txt');
    expect(asked).not.toContain('SECRET-HANDOFF');
    expect((await r.cli(['usage'])).out).toContain('stub stub-echo (medium) review');
    expect((await r.cli(['usage', '--suggest'])).out).toContain('first-pass 100%');
    expect(worktrees(r)).toHaveLength(1);
  });

  it('throws away what the reviewer changes and leaves the checkout alone', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'mine' } }], [`${id}:review`]: [{ write: { 'feature.txt': 'theirs', 'extra.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('they were thrown away with its copy');
    expect(run.out).toContain('extra.txt');
    expect(r.git('show', 'main:feature.txt')).toBe('mine');
    expect(r.exists('extra.txt')).toBe(false);
    expect(worktrees(r)).toHaveLength(1);
  });

  it('asks a person when changes are still wanted past maxRounds', async () => {
    const r = make();
    const id = r.ticket(1);
    const again = { status: 'changes' as const, handoff: 'Still wrong.' };
    r.plan({ [id]: [{ write: { 'a.txt': 'a' } }, { write: { 'b.txt': 'b' } }], [`${id}:review`]: [again, again] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('needs you: The reviewer asks for changes again');
    expect(r.git('branch', '--show-current')).toBe('main');
    expect(r.git('log', '--oneline', 'main')).not.toContain('1.0.1');
    expect((await r.cli(['next'])).out).toContain('Still wrong.');
  });

  it('never counts a review that did not run as approval, and reviews on the rerun', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }], [`${id}:review`]: [{ exit: 2 }, {}] });
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('did not happen (exit 2), so nothing is released');
    expect(r.readTicket(id).status).toBe('in-progress');
    expect(r.git('log', '--oneline', 'main')).not.toContain('1.0.1');
    const again = await r.cli(['run', '--once']);
    expect(again.status, again.out).toBe(0);
    expect(outcomes(r)).toEqual(['Check passed', 'Review failed', 'Approved']);
  });

  it('holds a review back while the account is out of usage, and takes it from the budget', async () => {
    const r = make({ config: { budget: { perTicket: 3, assume: 2 } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('did not happen');
    expect(run.out).toContain('per-ticket budget');
    expect(r.git('log', '--oneline', 'main')).not.toContain('1.0.1');
  });

  it('waits out or stops on a usage limit like a build does', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }], [`${id}:review`]: [{ limit: { resetsInSeconds: 3600 } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(1);
    expect(run.out).toContain('is out of usage');
    expect(r.readTicket(id).agentUsage?.map(({ outcome, stopReason }) => [outcome, stopReason])).toEqual([['Check passed', 'passed'], ['Review failed', 'usage-limit']]);
    const again = await r.cli(['run', '--once']);
    expect(again.out).toContain('limit is at 100%');
    expect(r.git('log', '--oneline', 'main')).not.toContain('1.0.1');
  });

  it('reviews before the owner is asked to approve', async () => {
    const criteria = [{ checked: false, text: 'It is done.' }, { checked: false, text: 'The owner approved it.' }];
    const r = make({ config: { paths: { log: undefined, logArchive: undefined } } });
    const id = r.ticket(1, { criteria });
    const ticket = JSON.stringify({ ...r.readTicket(id), status: 'in-progress', criteria: [{ checked: true, text: 'It is done.' }, criteria[1]] });
    r.plan({
      [id]: [{ status: 'blocked', write: { 'docs/tickets/T-001-sample.json': ticket, 'feature.txt': 'x' } }, { status: 'blocked', write: { 'feature.txt': 'y' } }],
      [`${id}:review`]: [{ status: 'changes', handoff: 'Say y.' }, {}],
    });
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out.indexOf('Review approved')).toBeGreaterThan(-1);
    expect(run.out.indexOf('Review approved')).toBeLessThan(run.out.indexOf('needs your approval'));
    expect(outcomes(r)).toEqual(['Blocked', 'Changes requested', 'Blocked', 'Approved']);
  });

  it('reviews a ticket that was closed by hand before committing it', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }], [`${id}:review`]: [{ exit: 2 }, {}] });
    expect((await r.cli(['run', '--once'])).status).toBe(1);
    expect((await r.cli(['move', id, 'done', '1.0.1'])).status).toBe(0);
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).not.toContain('Running T-001');
    expect(outcomes(r)).toEqual(['Check passed', 'Review failed', 'Approved']);
    expect(r.git('show', 'main:feature.txt')).toBe('x');
  });

  it('is off by default', async () => {
    const r = make({ config: { review: undefined } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'feature.txt': 'x' } }] });
    await r.cli(['run', '--once']);
    expect(outcomes(r)).toEqual(['Check passed']);
  });
});
