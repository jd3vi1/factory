/** The example board: built as a person builds it, played through with its scripted agents, and reset. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openProject } from '../src/context.ts';
import { uiState } from '../src/state/state.ts';

const script = resolve(import.meta.dirname, '../demo/board/run.mjs');
const base = mkdtempSync(join(tmpdir(), 'factory-example-'));
const dir = join(base, 'shop');
const example = (...args: string[]) => spawnSync(process.execPath, [script, '--no-ui', '--folder', dir, ...args], { encoding: 'utf8' });
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
const bin = (name: string) => join(dir, '.git/bin', name);
const state = () => uiState(openProject(dir, { ...process.env, CLAUDE_BIN: bin('claude'), CODEX_BIN: bin('codex'), AGY_BIN: bin('agy') }));

beforeAll(() => { expect(example().status).toBe(0); }, 60_000);
afterAll(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('demo/board', () => {
  it('has a ticket in every state the board can show', () => {
    const { tickets, runs, unattended, problem } = state();
    const kinds = new Set(tickets.map(({ needs }) => needs?.kind));
    for (const kind of ['answer', 'approve', 'merge']) expect(kinds, kind).toContain(kind);
    expect(new Set(tickets.map(({ status }) => status))).toEqual(new Set(['needs-human', 'in-progress', 'ready', 'backlog', 'done', 'wontfix']));
    for (const has of [
      tickets.some(({ plan }) => plan), tickets.some(({ draft, source }) => draft && source), tickets.some(({ designs }) => designs),
      tickets.some(({ missingDesigns }) => missingDesigns.length), tickets.some(({ waitingOn }) => waitingOn.length),
      tickets.some(({ warnings }) => warnings.length), tickets.some(({ review }) => review.length > 1), new Set(tickets.map(({ epic }) => epic)).size > 2,
    ]) expect(has).toBe(true);
    expect(runs).toMatchObject([{ state: 'dead' }]);
    expect(unattended).toContain('1 released');
    expect(problem).toBeNull();
    expect(git('status', '--porcelain')).toBe('');
    expect(git('log', '--all', '--format=%ae')).toMatch(/^(example@example\.invalid\s*)+$/);
  });

  it('uses its own script for every agent, and starts over with --reset', () => {
    for (const name of ['claude', 'codex', 'agy']) expect(readFileSync(bin(name), 'utf8')).toContain(`agent.mjs' ${name} `);
    writeFileSync(join(dir, 'mine.txt'), 'x');
    expect(example().status).toBe(0);
    expect(existsSync(join(dir, 'mine.txt'))).toBe(true);
    expect(example('--reset').status).toBe(0);
    expect(existsSync(join(dir, 'mine.txt'))).toBe(false);
  }, 60_000);

  it('makes the changes asked for on the page under review, through the real command', () => {
    const env = { ...process.env, CLAUDE_BIN: bin('claude') };
    const factory = (...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/cli.ts'), ...args], { cwd: dir, encoding: 'utf8', env });
    expect(factory('changes', 'T-003', 'Say when delivery is free.').status).toBe(0);
    const run = factory('run', 'T-003', '--parallel', '1');
    expect(run.stdout + run.stderr).toContain('The basket page is ready to look at.');
    expect(git('-C', '.claude/worktrees/ticket-T-003', 'grep', '--no-index', '-c', 'Free delivery', '--', 'review/basket.html')).toContain(':1');
    expect(state().tickets.find(({ id }) => id === 'T-003')!.needs).toMatchObject({ kind: 'approve' });
  }, 60_000);

  it('takes a choice between options by name, and finishes with it', () => {
    const env = { ...process.env, CLAUDE_BIN: bin('claude') };
    const factory = (...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/cli.ts'), ...args], { cwd: dir, encoding: 'utf8', env });
    expect(factory('approve', 'T-026').stderr).toContain('say which one');
    expect(factory('answer', 'T-026', 'B: Quiet beach').status).toBe(0);
    factory('run', 'T-026', '--parallel', '1');
    expect(state().tickets.find(({ id }) => id === 'T-026')!.needs).toMatchObject({ kind: 'merge' });
  }, 60_000);

  it('drafts a ticket through the real command', () => {
    const env = { ...process.env, CLAUDE_BIN: bin('claude') };
    const run = spawnSync(process.execPath, [resolve(import.meta.dirname, '../src/cli.ts'), 'draft', 'Add a search box'], { cwd: dir, encoding: 'utf8', env });
    expect(run.stdout).toMatch(/Drafted \S+T-027-add-a-search-box\.json/);
    expect(state().tickets.find(({ id }) => id === 'T-027')).toMatchObject({ draft: true, title: 'Add a search box' });
  }, 60_000);

  it('leaves a folder it did not make alone', () => {
    writeFileSync(join(base, 'keep.txt'), 'x');
    const run = spawnSync(process.execPath, [script, '--no-ui', '--reset', '--folder', base], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('--folder <path>');
    expect(existsSync(join(base, 'keep.txt'))).toBe(true);
  });
});
