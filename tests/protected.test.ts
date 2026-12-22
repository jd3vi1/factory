/** Protected paths and tampered criteria, in whole runs with the stub agent. */
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/load.ts';
import { globToRegExp } from '../src/runner/protected.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const matches = (path: string) => parseConfig({ project: { ticketPrefix: 'T' } }).protected.some((glob) => globToRegExp(glob).test(path));

describe('default protected paths', () => {
  it('cover the runner, CI and tool settings, not mixed files', () => {
    for (const path of ['factory.config.json', '.github/workflows/ci.yml', 'vitest.config.ts', 'web/jest.config.js', 'playwright.config.ts', 'pytest.ini', 'eslint.config.js', '.eslintrc.json', 'ruff.toml', 'tsconfig.build.json']) {
      expect(matches(path), path).toBe(true);
    }
    for (const path of ['package.json', 'pyproject.toml', 'src/factory.config.json', 'src/vitest.ts', '.github/CODEOWNERS', 'docs/tsconfig.md']) {
      expect(matches(path), path).toBe(false);
    }
  });
});

describe.concurrent('protected paths', () => {
  it('leaves a run that changed one on its branch in merge mode', async () => {
    const r = make({ config: { git: { mode: 'merge', push: false } } });
    const one = r.ticket(1);
    const two = r.ticket(2);
    r.plan({ [one]: [{ write: { 'vitest.config.ts': 'export default {}' } }], [two]: [{ write: { 'two.txt': 'two' } }] });
    const run = await r.cli(['run']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Protected paths changed, so this is not released by itself: vitest.config.ts.');
    expect(run.out).toContain('git merge --no-ff stub/T-001');
    expect(r.git('show', 'main:two.txt')).toBe('two');
    expect(() => r.git('show', 'main:vitest.config.ts')).toThrow();
    expect(r.git('show', 'stub/T-001:docs/tickets/T-001-sample.json')).toContain('Protected paths changed');
    // Held, so neither the queue nor a named run does it again.
    expect((await r.cli(['run', '--once'])).out).toContain('No runnable tickets');
    expect((await r.cli(['run', one])).out).toContain('waits to reach main');
  });

  it('pushes the branch for a pull request when gh and a remote exist, and counts a deletion', async () => {
    const r = make({ files: { 'tsconfig.json': '{}' } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ remove: ['tsconfig.json'] }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('stub/T-001 was pushed');
    expect(run.out).toContain('tsconfig.json');
    expect(r.remoteGit('rev-parse', 'refs/heads/stub/T-001')).toBe(r.git('rev-parse', 'stub/T-001'));
    expect(r.remoteGit('rev-parse', 'refs/heads/main')).toBe(r.git('rev-parse', 'main'));
    expect(r.git('tag', '--list')).toBe('');
    expect(r.git('branch', '--show-current')).toBe('main');
  });

  it('merges as usual what a ticket allows, what is turned off, and ignores an agent that writes allows', async () => {
    const allowed = make();
    const one = allowed.ticket(1, { allows: ['tsconfig.json'] });
    allowed.plan({ [one]: [{ write: { 'tsconfig.json': '{}' } }] });
    expect((await allowed.cli(['run', '--once'])).out).toContain('was merged into main');

    const off = make({ config: { protected: [] } });
    const two = off.ticket(1);
    off.plan({ [two]: [{ write: { 'tsconfig.json': '{}' } }] });
    expect((await off.cli(['run', '--once'])).out).toContain('was merged into main');

    const cheat = make({ config: { git: { mode: 'merge', push: false } } });
    const three = cheat.ticket(1);
    const forged = JSON.stringify({ ...cheat.readTicket(three), allows: ['**'], criteria: [{ checked: true, text: 'It is done.' }], status: 'in-progress' });
    cheat.plan({ [three]: [{ noTick: true, write: { 'docs/tickets/T-001-sample.json': forged, 'tsconfig.json': '{}', 'factory.config.json': JSON.stringify({ ...JSON.parse(cheat.read('factory.config.json')), protected: [] }) } }] });
    const run = await cheat.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('factory.config.json, tsconfig.json');
    expect(cheat.git('show', 'stub/T-001:docs/tickets/T-001-sample.json')).not.toContain('allows');
  });

  it('names the paths in local mode without changing how it releases', async () => {
    const r = make({ config: { git: { mode: 'local' } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { '.github/workflows/ci.yml': 'on: push' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('is committed on stub/T-001');
    expect(run.out).toContain('.github/workflows/ci.yml');
  });
});

describe.concurrent('criteria changed by the agent', () => {
  it('sends them back as a gap', async () => {
    const r = make();
    const id = r.ticket(1);
    const softened = JSON.stringify({ ...r.readTicket(id), status: 'in-progress', criteria: [{ checked: true, text: 'It is roughly done.' }] });
    const restored = JSON.stringify({ ...r.readTicket(id), status: 'in-progress', criteria: [{ checked: true, text: 'It is done.' }] });
    r.plan({ [id]: [{ noTick: true, write: { 'docs/tickets/T-001-sample.json': softened, 'a.txt': 'a' } }, { noTick: true, write: { 'docs/tickets/T-001-sample.json': restored } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(r.read('.cache/ticket-runs/T-001/attempt-2.prompt.txt')).toContain('removed: It is done. | added: It is roughly done.');
    expect(r.readTicket(id).agentUsage?.map(({ outcome }) => outcome)).toEqual(['Check passed']);
  });
});
