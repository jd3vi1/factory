/** `factory draft`, `accept` and the ticket warnings, with a scripted drafting agent. */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { withSnapshotWorktree } from '../src/git/snapshot.ts';
import { openCheckout } from '../src/runner/checkout.ts';
import { selectTicket } from '../src/runner/select.ts';
import { ticketWarnings } from '../src/tickets/quality.ts';
import { CLI, tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const AGENT = join(import.meta.dirname, 'helpers/draft-agent.mjs');
const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  const plan = join(repo.root, 'draft.json');
  const draft = (step: object, args: string[]) => {
    repo.write('draft.json', JSON.stringify(step), repo.root);
    return repo.cli(['draft', ...args, '--agent', 'stub'], { FACTORY_STUB: AGENT, FACTORY_STUB_DRAFT: plan });
  };
  return Object.assign(repo, { draft, prompt: () => repo.read('draft.json.prompt', repo.root) });
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const answer = {
  title: 'Export as CSV', type: 'feature', priority: 'P2', epic: 'Reports', what: 'Add a CSV export.',
  criteria: ['The export holds one row per record.'], startHere: ['src/report.js: toRows', 'src/missing.js', 'toRows'],
  verify: ['node check.mjs'], dependsOn: ['T-999'], recommended: { agent: 'stub', model: 'echo', effort: 'low', why: 'Small.' },
};
const read = (repo: Repo, file: string) => JSON.parse(repo.read(`docs/tickets/${file}`)) as Record<string, unknown>;
const FILE = 'T-001-export-as-csv.json';

// Several whole CLI runs a test, which outlast the default limit on a busy machine.
describe.concurrent('factory draft', { timeout: 90_000 }, () => {
  it('writes a draft that nothing runs until it is accepted', async () => {
    const r = make({ files: { 'src/report.js': 'export const toRows = 1;\n' } });
    const made = await r.draft({ answer }, ['Export the report']);
    expect(made.status, made.out).toBe(0);
    expect(made.out).toContain('Dropped from startHere, not found in the project: src/missing.js.');
    expect(made.out).toContain('Dropped from dependsOn, no such ticket: T-999.');
    expect(r.prompt()).toContain('The request: Export the report');
    expect(r.prompt()).toContain('The owner approves one of the options.');
    expect(read(r, FILE)).toMatchObject({
      id: 'T-001', status: 'backlog', draft: true, epic: 'Reports', startHere: ['src/report.js: toRows', 'toRows'],
      criteria: [{ checked: false }], draftUsage: [{ role: 'draft', outcome: 'Drafted', provider: 'stub' }],
    });
    expect(read(r, FILE)).not.toHaveProperty('agentUsage');
    expect(r.read('docs/tickets/BOARD.md')).toContain('Export as CSV (draft)');

    r.commit('draft');
    r.git('push', '--quiet', 'origin', 'main');
    // What the queue reads, asked directly; the named runs below go through the CLI.
    const ctx = r.context();
    expect(selectTicket(ctx, openCheckout(ctx, {}), undefined)).toBeUndefined();
    expect(ctx.lines.join('\n')).toContain('Skipping T-001');
    expect(ctx.lines.join('\n')).toContain('factory accept T-001');
    const named = await r.cli(['run', 'T-001']);
    expect(named.status).toBe(1);
    expect(named.out).toContain('T-001 is a draft.');
    const batch = await r.cli(['run', 'T-001', '--worktree']);
    expect(batch.out).toContain('T-001 is a draft.');
    expect(r.git('branch', '--list', 'stub/T-001')).toBe('');

    const revised = await r.draft({ answer: { ...answer, title: 'Export as CSV', criteria: ['Totals are left out.'] } }, ['--edit', 'T-001', 'No totals']);
    expect(revised.status, revised.out).toBe(0);
    expect(r.prompt()).toContain('The change asked for: No totals');
    expect(read(r, FILE)).toMatchObject({ draft: true, criteria: [{ text: 'Totals are left out.' }], draftUsage: [{}, { outcome: 'Revised' }] });

    const accepted = await r.cli(['accept', 'T-001']);
    expect(accepted.status, accepted.out).toBe(0);
    expect(read(r, FILE)).toMatchObject({ status: 'ready' });
    expect(read(r, FILE)).not.toHaveProperty('draft');
    expect((await r.cli(['accept', 'T-001'])).out).toContain('nothing waiting to be accepted');
    expect((await r.draft({ answer }, ['--edit', 'T-001', 'x'])).out).toContain('is not a draft');
  });

  it('runs the agent in a throwaway copy that sees uncommitted work and leaves the checkout alone', async () => {
    const r = make({ files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } });
    r.write('a.txt', 'staged\n');
    r.git('add', 'a.txt');
    r.write('note.txt', 'untracked\n');
    const refs = r.git('for-each-ref');
    const made = await r.draft({
      answer, see: ['a.txt', 'note.txt'], stage: true,
      write: { 'a.txt': 'agent\n', 'new.txt': 'agent\n' }, remove: ['note.txt'],
      meanwhile: { [join(r.dir, 'b.txt')]: 'edited during the draft\n' },
    }, ['Anything']);
    expect(made.status, made.out).toBe(0);
    expect(r.read('draft.json.seen', r.root)).toBe('staged\nuntracked\n');
    expect(made.out).toContain('thrown away with its copy: a.txt, new.txt, note.txt.');
    expect(r.read('a.txt')).toBe('staged\n');
    expect(r.read('b.txt')).toBe('edited during the draft\n');
    expect(r.read('note.txt')).toBe('untracked\n');
    expect(r.exists('new.txt')).toBe(false);
    expect(r.git('diff', '--cached', '--name-only')).toBe('a.txt');
    expect(r.git('for-each-ref')).toBe(refs);
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
    expect(readdirSync(join(r.dir, '.cache/ticket-runs/snapshots'))).toEqual([]);
  });

  it('removes the copy when interrupted', async () => {
    const r = make();
    r.write('draft.json', JSON.stringify({ hang: true }), r.root);
    const child = spawn(process.execPath, [CLI, 'draft', 'Anything', '--agent', 'stub'], {
      cwd: r.dir, stdio: 'ignore', env: { ...r.env, FACTORY_STUB: AGENT, FACTORY_STUB_DRAFT: join(r.root, 'draft.json') },
    });
    const ended = new Promise((resolve) => child.once('exit', (_code, signal) => resolve(signal)));
    while (!r.exists('draft.json.cwd', r.root)) await sleep(50);
    const copy = r.read('draft.json.cwd', r.root);
    expect(copy).toContain('snapshots');
    child.kill('SIGINT');
    expect(await ended).toBe('SIGINT');
    expect(existsSync(copy)).toBe(false);
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('copies the files of a repository with no commit yet', async () => {
    const r = make({ remote: false });
    const ctx = r.context();
    r.git('update-ref', '-d', 'refs/heads/main');
    r.write('fresh.txt', 'new\n');
    expect(await withSnapshotWorktree(ctx, (cwd) => readFileSync(join(cwd, 'fresh.txt'), 'utf8'))).toBe('new\n');
    await expect(withSnapshotWorktree(ctx, () => { throw new Error('broke'); })).rejects.toThrow('broke');
    expect(r.git('for-each-ref')).toBe('');
    expect(r.git('worktree', 'list').split('\n')).toHaveLength(1);
  });

  it('writes nothing when the agent fails or answers with something else', async () => {
    const r = make();
    const bad = await r.draft({ answer: { title: 'x' } }, ['Anything']);
    expect(bad.status).toBe(1);
    expect(bad.out).toContain('No ticket was written.');
    expect((await r.draft({ exit: 2 }, ['Anything'])).out).toContain('The agent did not finish (exit 2)');
    expect(r.exists('docs/tickets/BOARD.md')).toBe(false);
  });

  it('warns, without blocking, about tickets that are hard to pass', async () => {
    const r = make();
    r.ticket(1, { criteria: Array.from({ length: 7 }, (_, n) => ({ checked: false, text: `Case ${n} prints ${n}.` })) });
    r.ticket(2, { criteria: [{ checked: false, text: 'The export works well.' }] });
    expect((await r.cli(['show', 'T-001'])).out).toContain('T-001 has 7 criteria: consider splitting it');
    const made = await r.cli(['new', 'bug', 'P1', 'Sample', 'Broken']);
    expect(made.status).toBe(0);
    expect(made.out).toContain('has no criteria');
    const doctor = await r.cli(['doctor', '--json']);
    const quality = (JSON.parse(doctor.stdout) as { id: string; level: string; ok: boolean; message: string }[]).find((c) => c.id === 'quality')!;
    expect(quality).toMatchObject({ ok: false, level: 'warning' });
    expect(quality.message).toContain('T-002 has a criterion that cannot be checked');
  });
});

describe('ticketWarnings', () => {
  const warn = (text: string) => ticketWarnings({ criteria: [{ text }] }).length > 0;
  it('flags only criteria nobody could check', () => {
    for (const text of ['It works.', 'Search works well', 'The page looks good.', 'It behaves as expected', 'A user-friendly form']) {
      expect(warn(text), text).toBe(true);
    }
    for (const text of ['It is done.', 'The export holds one row per record.', 'Works with an empty list: prints nothing.']) expect(warn(text), text).toBe(false);
  });

  it('flags a choice for the owner that nothing waits for', () => {
    const warn = (what: string, ...criteria: string[]) => ticketWarnings({ what, criteria: criteria.map((text) => ({ text })) }).some((one) => one.includes('a choice for the owner'));
    expect(warn('Draw three banners.', 'The README asks the owner to choose one.')).toBe(true);
    expect(warn('Build it once the owner picks an option.', 'There are three banners.')).toBe(true);
    expect(warn('Build it once the owner picks an option.', 'There are three banners.', 'The owner approves one of the options.')).toBe(false);
    expect(warn('The owner can select a colour for the shop.', 'The colour is saved.')).toBe(false);
  });
});
