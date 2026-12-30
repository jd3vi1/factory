import { afterEach, describe, expect, it } from 'vitest';
import { mainRef, readTicketBranches } from '../src/git/branches.ts';
import { readAtOnce, tipsOf, workBranches } from '../src/git/heads.ts';
import { keptAnswer } from '../src/git/remembering.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

let repo: Repo;
afterEach(() => repo.done());

function branch(name: string, files: Record<string, string> = {}): void {
  repo.git('switch', '--quiet', '-c', name, 'main');
  for (const [file, text] of Object.entries(files)) repo.write(file, text);
  if (Object.keys(files).length) {
    repo.git('add', '-A');
    repo.git('commit', '--quiet', '-m', name);
  }
  repo.git('switch', '--quiet', 'main');
}
const names = (id: string) => workBranches(repo.context(), id).map(({ name }) => name);
const counted = (id: string) => {
  const ctx = repo.context();
  return readTicketBranches(ctx.git, Object.keys(ctx.providers), id, mainRef(ctx)).filter(({ ahead }) => ahead > 0).map(({ name }) => name);
};

describe('the branches that hold work', () => {
  it('are those with commits main lacks, two agents included', () => {
    repo = tempRepo({ remote: false });
    branch('stub/T-001', { 'a.txt': 'a' });
    branch('claude/T-001', { 'b.txt': 'b' });
    branch('stub/T-002');
    branch('stub/T-003', { 'c.txt': 'c' });
    repo.git('merge', '--quiet', '--no-ff', '--no-edit', 'stub/T-003');
    for (const id of ['T-001', 'T-002', 'T-003', 'T-004']) expect(names(id), id).toEqual(counted(id));
    expect(names('T-001')).toEqual(['claude/T-001', 'stub/T-001']);
    expect(names('T-002')).toEqual([]);
    expect(workBranches(repo.context(), 'T-001')[0]!.tip).toBe(repo.git('rev-parse', 'claude/T-001'));
  });

  it('are asked about main only when the ticket has a branch', () => {
    repo = tempRepo({ remote: false });
    repo.git('branch', '--quiet', '-m', 'main', 'trunk');
    expect(names('T-001')).toEqual([]);
    repo.git('branch', 'stub/T-001');
    expect(() => names('T-001')).toThrow();
    expect(tipsOf(repo.context()).get('stub/T-001')).toBe(repo.git('rev-parse', 'trunk'));
  });

  it('have their files read together, as `git show` reads them', () => {
    repo = tempRepo({ remote: false });
    branch('stub/T-001', { 'one.txt': '\n  Tïtle — ✓ 日本\r\n\n', 'two words.txt': 'two', 'empty.txt': '', 'folder/three.txt': 'three\n' });
    const ctx = repo.context();
    const tip = tipsOf(ctx).get('stub/T-001')!;
    const specs = ['one.txt', 'gone.txt', 'two words.txt', 'no such file.txt', 'empty.txt', 'folder', 'folder/three.txt'].map((path) => `${tip}:${path}`);
    readAtOnce(ctx, specs);
    for (const spec of specs) {
      const there = !/gone|no such|folder$/.test(spec);
      expect(keptAnswer(ctx, ['show', spec]), spec).toBe(there ? ctx.gitRaw('show', spec) : undefined);
    }
  });
});
