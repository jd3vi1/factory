/** Plan approval in whole runs with the stub agent. */
import { afterAll, describe, expect, it } from 'vitest';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options: RepoOptions = {}) => {
  const repo = tempRepo({ ...options, config: { plan: { approval: true }, ...options.config } });
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const plan = { handoff: 'Change feature.txt and run the check.', write: { 'sneaky.txt': 'x' } };
const build = { write: { 'feature.txt': 'done' } };

describe.concurrent('plan approval', () => {
  it('plans without changing code, then builds what was accepted', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [`${id}:plan`]: [plan], [id]: [build] });
    const first = await r.cli(['run', '--once']);
    expect(first.status, first.out).toBe(0);
    expect(first.out).toContain('factory accept T-001');
    expect(first.out).toContain('thrown away with its copy: sneaky.txt');
    expect(r.exists('sneaky.txt')).toBe(false);
    expect((await r.cli(['show', id])).out).toContain('Change feature.txt');
    expect((await r.cli(['run', id])).out).toContain('No agent was run.');

    const accepted = await r.cli(['accept', id]);
    expect(accepted.status, accepted.out).toBe(0);
    const second = await r.cli(['run', '--once']);
    expect(second.status, second.out).toBe(0);
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('Approved plan\nChange feature.txt');
    expect(r.git('show', 'main:feature.txt')).toBe('done');
    expect(r.readTicket(id).agentUsage?.map(({ outcome }) => outcome)).toEqual(['Planned', 'Check passed']);
    expect((await r.cli(['usage', '--suggest'])).out).toContain('first-pass 100%');
  });

  it('takes an answer as approval with guidance', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [`${id}:plan`]: [plan], [id]: [build] });
    await r.cli(['run', '--once']);
    expect((await r.cli(['answer', id, 'Also mention it.'])).status).toBe(0);
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    const prompt = r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt');
    expect(prompt).toContain('The owner answered: Also mention it.');
    expect(prompt).toContain('Approved plan');
  });

  it('starts no planning the budget does not cover', async () => {
    const r = make({ config: { budget: { perTicket: 1, assume: 2 } } });
    const id = r.ticket(1);
    r.plan({ [`${id}:plan`]: [plan] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(3);
    expect(run.out).toContain('per-ticket budget');
    expect(run.out).not.toContain('Planning T-001');
    expect(r.readTicket(id).agentUsage).toBeUndefined();
  });

  it('is off by default', async () => {
    const r = make({ config: { plan: undefined } });
    const id = r.ticket(1);
    r.plan({ [id]: [build] });
    expect((await r.cli(['run', '--once'])).out).toContain('was merged into main');
  });
});
