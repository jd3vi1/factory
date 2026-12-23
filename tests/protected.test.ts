/** Protected paths and tampered criteria, in whole runs with the stub agent. */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config/load.ts';
import { globToRegExp, protectedHits } from '../src/runner/protected.ts';
import { removedTests } from '../src/runner/removed-tests.ts';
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

const PACKAGE = { name: 'sample', version: '1.0.0', private: true, scripts: { test: 'node check.mjs', lint: 'node check.mjs' } };
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const withScripts = { 'package.json': json(PACKAGE) };
// The runner bumps before the agent works, so a rewrite of the whole file keeps the new number.
const built = { ...PACKAGE, version: '1.0.1' };
const rewritten = json({ ...built, scripts: { ...PACKAGE.scripts, test: 'true' } });

describe.concurrent('protected JSON keys', () => {
  it('keeps a rewritten test script off main in merge mode', async () => {
    const r = make({ files: withScripts, config: { git: { mode: 'merge', push: false } } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'package.json': rewritten } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Protected paths changed, so this is not released by itself: package.json#scripts.');
    expect(r.git('show', 'main:package.json')).toContain('"test": "node check.mjs"');
    expect((await r.cli(['run', '--once'])).out).toContain('No runnable tickets');
  });

  it('merges a dependency change, with the version bumped and nothing said', async () => {
    const r = make({ files: withScripts });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'package.json': json({ dependencies: { zod: '^4.0.0' }, ...built }) } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('was merged into main');
    expect(run.out).not.toContain('Protected paths');
    expect(run.out).not.toContain('Test files were removed');
    expect(JSON.parse(r.git('show', 'main:package.json'))).toMatchObject({ version: '1.0.1', dependencies: { zod: '^4.0.0' } });
    expect(r.readTicket(id).notes).toBeUndefined();
  });

  it('merges what a ticket allows, by key or by file, and when protection is off', async () => {
    for (const [fields, config] of [[{ allows: ['package.json#scripts'] }, {}], [{ allows: ['package.json'] }, {}], [{}, { protected: [] }]]) {
      const r = make({ files: withScripts, config });
      const id = r.ticket(1, fields);
      r.plan({ [id]: [{ write: { 'package.json': rewritten } }] });
      const run = await r.cli(['run', '--once']);
      expect(run.out).toContain('was merged into main');
    }
  });

  it('judges keys, not text', () => {
    const r = make({ files: { ...withScripts, 'web/package.json': json({ name: 'web' }), 'data.json': '{}' } });
    const one = r.ticket(1);
    const two = r.ticket(2, { allows: ['**/package.json#jest'] });
    const three = r.ticket(3, { allows: ['package.json#scripts'] });
    const base = r.git('rev-parse', 'main');
    const hits = (id = one) => protectedHits(r.context(), { base, file: `${id}-sample.json` });
    const set = (file: string, text: string) => r.write(file, text);

    // Order, layout, dependencies and the version are not the keys guarded.
    set('package.json', JSON.stringify({ scripts: { lint: 'node check.mjs', test: 'node check.mjs' }, private: true, version: '2.0.0', name: 'sample', devDependencies: {} }));
    expect(hits()).toEqual([]);
    // Added and removed keys count, in a nested package too.
    set('package.json', json({ name: 'sample', version: '1.0.0', private: true }));
    set('web/package.json', json({ name: 'web', jest: {}, eslintConfig: {} }));
    expect(hits()).toEqual(['package.json#scripts', 'web/package.json#eslintConfig', 'web/package.json#jest']);
    expect(hits(two)).toEqual(['package.json#scripts', 'web/package.json#eslintConfig']);
    expect(hits(three)).toEqual(['web/package.json#eslintConfig', 'web/package.json#jest']);
    // Invalid JSON cannot be judged, and one key's allowance does not cover it.
    set('package.json', '{ "name": ');
    set('web/package.json', json({ name: 'web' }));
    expect(hits()).toEqual(['package.json']);
    expect(hits(three)).toEqual(['package.json']);
    // A file added or deleted counts only for the keys it has or had.
    rmSync(join(r.dir, 'package.json'));
    set('new/package.json', json({ name: 'new' }));
    expect(hits()).toEqual(['package.json#scripts']);
    set('new/package.json', json({ scripts: {} }));
    expect(hits()).toEqual(['new/package.json#scripts', 'package.json#scripts']);
  });

  it('holds a version source protected whole as before, and one allowed key lets only that through', () => {
    const r = make({ files: withScripts, config: { protected: ['package.json'] } });
    const one = r.ticket(1);
    const two = r.ticket(2, { allows: ['package.json#scripts'] });
    const base = r.git('rev-parse', 'main');
    const hits = (id: string) => protectedHits(r.context(), { base, file: `${id}-sample.json` });
    r.write('package.json', json({ ...PACKAGE, version: '1.0.1' }));
    expect(hits(one)).toEqual([]);
    r.write('package.json', json({ ...PACKAGE, version: '1.0.1', scripts: {} }));
    expect(hits(one)).toEqual(['package.json']);
    expect(hits(two)).toEqual([]);
    r.write('package.json', json({ ...PACKAGE, scripts: {}, private: false }));
    expect(hits(two)).toEqual(['package.json']);
  });
});

describe.concurrent('removed test files', () => {
  it('are named in the log and the ticket, and still released', async () => {
    const r = make({ files: { 'src/a.test.ts': 'a', 'keep.txt': 'k' } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ remove: ['src/a.test.ts'] }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Test files were removed: src/a.test.ts.');
    expect(run.out).toContain('was merged into main');
    expect(r.readTicket(id).notes?.map(({ text }) => text)).toEqual(['Test files were removed: src/a.test.ts.']);
  });

  it('counts a move out of the tests, not one within them', () => {
    const files = Object.fromEntries(['tests/kept.ts', 'pkg/test_out.py', 'pkg/x_test.go', '__tests__/y.js', 'src/b.spec.js', 'src/contest.ts'].map((path) => [path, `${path}\n`.repeat(5)]));
    const r = make({ files });
    const base = r.git('rev-parse', 'main');
    mkdirSync(join(r.dir, 'test'));
    r.git('mv', 'tests/kept.ts', 'test/kept.ts');
    r.git('mv', 'pkg/test_out.py', 'pkg/out.py');
    r.git('rm', '--quiet', 'pkg/x_test.go', '__tests__/y.js', 'src/b.spec.js', 'src/contest.ts');
    const gone = ['__tests__/y.js', 'pkg/test_out.py', 'pkg/x_test.go', 'src/b.spec.js'];
    expect(removedTests(r.context(), { base })).toEqual(gone);
    r.git('commit', '--quiet', '-m', 'moved');
    expect(removedTests(r.context(), { base, head: 'HEAD' })).toEqual(gone);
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
