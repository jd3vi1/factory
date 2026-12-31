import { lstatSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseMarkdownTicket } from '../src/init/adopt.ts';
import { init, ticketPrefix } from '../src/init/init.ts';
import { defaultPromptRules } from '../src/init/templates.ts';
import { upgrade } from '../src/init/upgrade.ts';
import { END, START } from '../src/init/managed.ts';
import { cargoProject, envWith, git, goProject, project, pytestProject, readJson, snapshot, tempDir, viteApp, write } from './init-fixtures.ts';

const options = () => ({ yes: true, today: '2026-01-15', env: { PATH: `${envWith('claude').PATH}:/usr/bin:/bin` } });
const read = (root: string, path: string) => readFileSync(join(root, path), 'utf8');

describe('init', () => {
  it('recommends OpenCode’s built-in model where it is the only agent', () => {
    const root = project();
    init(root, { ...options(), env: { PATH: `${envWith('opencode').PATH}:/usr/bin:/bin` }, prefix: 'T' });
    expect(readJson(root, 'factory.config.json')).toMatchObject({ agents: { default: 'opencode' } });
    expect(readJson(root, 'docs/tickets/T-001-try-the-factory.json')).toMatchObject({ recommended: { agent: 'opencode', model: 'flash' } });
  });

  it('sets up an empty repository', () => {
    const root = project();
    const report = init(root, options());
    expect(report.created).toEqual([
      'factory.config.json', 'docs/tickets/README.md', 'docs/tickets/DA-001-try-the-factory.json', 'AGENTS.md', 'CLAUDE.md', '.gitignore',
    ]);
    expect(report.changed).toEqual([]);
    expect(readJson(root, 'factory.config.json')).toEqual({
      $schema: 'https://raw.githubusercontent.com/jd3vi1/factory/main/schema.json',
      project: { ticketPrefix: 'DA' },
      gate: [{ name: 'whitespace', run: ['git', 'diff', '--check'] }],
      agents: { default: 'claude' },
    });
    expect(readJson(root, 'docs/tickets/DA-001-try-the-factory.json')).toMatchObject({
      id: 'DA-001', status: 'ready', created: '2026-01-15', recommended: { agent: 'claude' }, startHere: ['AGENTS.md'],
    });
    expect(lstatSync(join(root, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(read(root, 'CLAUDE.md')).toContain(START);
    expect(read(root, 'AGENTS.md')).toContain('`factory next`');
    expect(read(root, '.gitignore')).toBe('.cache/ticket-runs/\n.worktrees/\n');
    expect(`${read(root, 'AGENTS.md')}${read(root, 'docs/tickets/README.md')}`).not.toContain('{{');
    expect(report.next[0]).toContain('npm install --global');
  });

  it('adds scripts and matching commands in a Node project, keeping its formatting', () => {
    const root = project({ ...viteApp, 'package.json': `{\n\t"name": "demo-app",\n\t"version": "0.3.0",\n\t"scripts": {\n\t\t"test": "vitest run"\n\t}\n}\n` });
    const report = init(root, options());
    expect(report.changed).toEqual(['package.json']);
    expect(read(root, 'package.json')).toContain('\n\t\t"tickets:run": "factory run",\n');
    expect(read(root, 'package.json').endsWith('}\n')).toBe(true);
    const config = readJson(root, 'factory.config.json');
    expect(config.commands).toEqual({ tickets: 'pnpm tickets', run: 'pnpm tickets:run', verify: 'pnpm verify:focused' });
    expect(config).toMatchObject({
      version: { source: 'package.json' }, install: ['pnpm', 'install'],
      ports: { reserved: [5300], probe: { playwright: 4300 } },
      verify: { commands: { vitest: { run: ['pnpm', 'exec', 'vitest', 'run'] } } },
    });
    expect(config.git).toBeUndefined();
    expect(config.release).toEqual({ when: 'after-merge' });
    expect(read(root, 'AGENTS.md')).toContain('`pnpm verify:focused <kind> <files>`');
    expect(report.next[0]).toBe('pnpm add --save-dev @jd3vi1/factory');
  });

  it('suggests the typecheck and lint as the quick check, and keeps them in the gate, however often it runs', () => {
    const root = project({ 'package.json': { scripts: { typecheck: 'tsc', lint: 'eslint .', test: 'vitest run' } } });
    init(root, options());
    const config = readJson(root, 'factory.config.json');
    expect(config.quickCheck.map((step: { name: string }) => step.name)).toEqual(['typecheck', 'lint', 'changed-tests']);
    expect(config.quickCheck.at(-1)).toMatchObject({ maxSeconds: 60 });
    expect(config.gate.map((step: { name: string }) => step.name)).toEqual(['typecheck', 'lint', 'test']);
    init(root, options());
    expect(readJson(root, 'factory.config.json')).toEqual(config);
  });

  it('keeps a script the project already has, and leaves that command at its default', () => {
    const root = project({ 'package.json': { scripts: { tickets: 'node mine.js' } } });
    const report = init(root, options());
    expect(readJson(root, 'package.json').scripts.tickets).toBe('node mine.js');
    expect(readJson(root, 'factory.config.json').commands).toEqual({ run: 'npm run tickets:run --', verify: 'npm run verify:focused --' });
    expect(report.warnings.join()).toContain('"tickets" script');
  });

  it.each([['pytest', pytestProject], ['cargo', cargoProject], ['go', goProject]])('sets up a %s project without a package.json', (_, files) => {
    const root = project(files);
    const report = init(root, options());
    const config = readJson(root, 'factory.config.json');
    expect(config.commands).toBeUndefined();
    expect(config.gate.at(-1).name).toBe('test');
    expect(report.created).not.toContain('package.json');
  });

  it('picks pull requests only for a GitHub remote with gh', () => {
    const root = project();
    git(root, 'remote', 'add', 'origin', 'https://github.com/example/demo.git');
    init(root, { ...options(), env: { PATH: `${envWith('gh').PATH}:/usr/bin:/bin` } });
    expect(readJson(root, 'factory.config.json').git).toEqual({ mode: 'pr' });
  });

  it('adds to existing guides and ignore files without touching what is there', () => {
    const root = project({ 'AGENTS.md': '# Ours\r\n\r\nKeep me.\r\n', 'CLAUDE.md': 'Claude notes\n', '.gitignore': 'dist\n/.worktrees' });
    const report = init(root, options());
    expect(read(root, 'AGENTS.md').startsWith('# Ours\r\n\r\nKeep me.\r\n\r\n' + START + '\r\n')).toBe(true);
    expect(read(root, 'AGENTS.md')).not.toMatch(/[^\r]\n/);
    expect(read(root, 'CLAUDE.md')).toBe('Claude notes\n');
    expect(read(root, '.gitignore')).toBe('dist\n/.worktrees\n.cache/ticket-runs/\n');
    expect(report.changed).toEqual(['AGENTS.md', '.gitignore']);
    expect(report.warnings.join()).toContain('@AGENTS.md');
  });

  it('writes nothing to a guide with a missing end marker', () => {
    const root = project({ 'AGENTS.md': `${START}\nhalf\n` });
    const report = init(root, options());
    expect(read(root, 'AGENTS.md')).toBe(`${START}\nhalf\n`);
    expect(report.warnings.join()).toContain('Broken factory markers');
  });

  it('does not write through a link that leaves the project', () => {
    const outside = tempDir();
    write(outside, { 'guide.md': 'theirs\n' });
    const root = project();
    symlinkSync(join(outside, 'guide.md'), join(root, 'AGENTS.md'));
    symlinkSync(join(outside, 'missing'), join(root, '.gitignore'));
    const report = init(root, options());
    expect(read(outside, 'guide.md')).toBe('theirs\n');
    expect(snapshot(outside)).toEqual({ 'guide.md': 'theirs\n' });
    expect(report.warnings.filter((warning) => warning.includes('leads outside'))).toHaveLength(2);
  });

  it('changes nothing the second time', () => {
    const root = project(viteApp);
    init(root, options());
    const first = snapshot(root);
    const again = init(root, options());
    expect([again.created, again.changed]).toEqual([[], []]);
    expect(again.skipped.length).toBeGreaterThan(4);
    expect(snapshot(root)).toEqual(first);
  });

  it('plans without writing under dry run', () => {
    const root = project(viteApp);
    const before = snapshot(root);
    const planned = init(root, { ...options(), dryRun: true });
    expect(snapshot(root)).toEqual(before);
    expect(planned).toEqual(init(root, options()));
  });

  it('takes a prefix, and keeps a release log when asked', () => {
    const root = project({ VERSION: '1.4.0\n' });
    init(root, { ...options(), prefix: 'T', log: true });
    expect(readJson(root, 'factory.config.json')).toMatchObject({
      project: { ticketPrefix: 'T' }, paths: { log: 'docs/LOG.md', logArchive: 'docs/LOG-archive.md' }, version: { source: 'VERSION' },
    });
    expect(read(root, 'docs/LOG.md')).toContain('| Version | `1.4.0` |');
    expect(read(root, 'docs/tickets/T-001-try-the-factory.json')).toContain('"T-001"');
    expect(() => init(project(), { ...options(), prefix: '../x' })).toThrow('prefix');
  });

  it.each([['demo-app', 'DA'], ['weatherStation', 'WS'], ['widgets', 'WID'], ['a-b-c-d-e', 'ABCD'], ['x', 'TKT'], ['123', 'TKT']])(
    'derives a prefix from %s', (folder, prefix) => expect(ticketPrefix(folder)).toBe(prefix));
});

describe('adopt', () => {
  const files = {
    'tickets/README.md': 'not a ticket\n',
    'tickets/012-fix-login.md': '---\nstatus: Todo\ntype: bug\npriority: high\nowner: someone\n---\n# Login fails\n\nIt fails on retry.\n\n- [x] Reproduced\n- [ ] Fixed for\n  every retry\n\n```\n- [ ] not a criterion\n```\n',
    'tickets/old_idea.md': '---\nstatus: done\nflavour\n---\nSome idea.\n',
  };

  it('imports Markdown tickets once, keeping the originals and reporting what did not map', () => {
    const root = project(files);
    const report = init(root, { ...options(), adopt: true });
    expect(report.created).toContain('docs/tickets/DA-001-login-fails.json');
    expect(report.created).toContain('docs/tickets/DA-002-old-idea.json');
    expect(report.created.join()).not.toContain('try-the-factory');
    expect(readJson(root, 'docs/tickets/DA-001-login-fails.json')).toMatchObject({
      title: 'Login fails', type: 'bug', priority: 'P1', status: 'backlog', epic: 'Imported',
      what: 'It fails on retry.\n\n```\n- [ ] not a criterion\n```',
      criteria: [{ checked: true, text: 'Reproduced' }, { checked: false, text: 'Fixed for every retry' }],
      recommended: { agent: 'claude' },
      notes: [{ date: '2026-01-15', text: 'Imported from tickets/012-fix-login.md' }],
    });
    expect(readJson(root, 'docs/tickets/DA-002-old-idea.json')).not.toHaveProperty('recommended');
    expect(report.warnings.join('\n')).toMatch(/"owner" has no ticket field/);
    expect(report.warnings.join('\n')).toMatch(/flavour/);
    expect(report.warnings.join('\n')).toMatch(/no checkboxes/);
    expect(read(root, 'tickets/012-fix-login.md')).toBe(files['tickets/012-fix-login.md']);

    const after = snapshot(root);
    const again = init(root, { ...options(), adopt: true });
    expect([again.created, again.changed]).toEqual([[], []]);
    expect(snapshot(root)).toEqual(after);
  });

  it('takes a named folder, and says when there is nothing to import', () => {
    const root = project({ 'todo/a.md': '# A\n' });
    expect(init(root, { ...options(), adopt: 'todo/' }).created).toContain('docs/tickets/DA-001-a.json');
    expect(init(project(), { ...options(), adopt: true }).warnings.join()).toContain('Nothing to import');
  });

  it('reports values it does not know', () => {
    const { ticket, problems } = parseMarkdownTicket('a.md', '---\nstatus: someday\ndate: June\n---\n# A\n- [ ] x\n');
    expect(ticket).toMatchObject({ status: 'backlog' });
    expect(problems).toHaveLength(2);
  });
});

describe('upgrade', () => {
  it('rewrites the managed parts and keeps the rest', () => {
    const root = project();
    init(root, options());
    const guide = read(root, 'AGENTS.md');
    const readme = read(root, 'docs/tickets/README.md');
    write(root, {
      'AGENTS.md': `${guide.replace('Work is tracked', 'Old words')}\nMine.\n`,
      'docs/tickets/README.md': `Before.\n\n${readme.replace('# Tickets', '# Old')}`,
    });
    expect(upgrade(root, { dryRun: true }).changed).toHaveLength(2);
    expect(read(root, 'AGENTS.md')).toContain('Old words');
    expect(upgrade(root).changed).toEqual(['AGENTS.md', 'docs/tickets/README.md']);
    expect(read(root, 'AGENTS.md')).toBe(`${guide}\nMine.\n`);
    expect(read(root, 'docs/tickets/README.md')).toBe(`Before.\n\n${readme}`);
    expect(upgrade(root).changed).toEqual([]);
  });

  it('warns about broken or missing blocks and writes nothing', () => {
    const root = project();
    init(root, options());
    write(root, { 'AGENTS.md': 'no block\n', 'docs/tickets/README.md': `${START}\nno end\n` });
    const report = upgrade(root);
    expect(report.changed).toEqual([]);
    expect(report.warnings).toHaveLength(2);
    expect(read(root, 'docs/tickets/README.md')).not.toContain(END);
  });

  it('asks for init first', () => {
    expect(() => upgrade(project())).toThrow('factory init');
  });
});

describe('prompt rules', () => {
  it('use only the placeholders every run can fill', () => {
    const rules = defaultPromptRules().join('\n');
    expect([...new Set(rules.match(/\{\w+\}/g))].sort()).toEqual(['{guide}', '{ticketId}']);
  });
});
