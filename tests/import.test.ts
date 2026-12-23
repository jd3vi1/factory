/** `factory import github`, with a scripted `gh`. */
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { importCommand, type ImportValues } from '../src/cli/import.ts';
import { parseConfig } from '../src/config/load.ts';
import { mapIssue, type Issue } from '../src/import/github.ts';
import { openCheckout } from '../src/runner/checkout.ts';
import { selectTicket } from '../src/runner/select.ts';
import { tempRepo, type Repo } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const url = (number: number, kind = 'issues') => `https://github.com/o/r/${kind}/${number}`;
const issue = (number: number, fields: Partial<Issue> = {}): Issue => ({ number, title: `Invented ${number}`, body: 'Invented body.', labels: [], url: url(number), state: 'OPEN', ...fields });

/** A repo whose `gh` lists `issues`, views them by number, records its arguments, or fails as told. */
function make(issues: Issue[], fail?: { code: number; stderr: string }) {
  const r = tempRepo({ remote: false });
  repos.push(r);
  const bin = join(r.root, 'bin');
  r.write('gh', `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(r.root, 'gh-calls.jsonl'))}, JSON.stringify(args) + '\\n');
const fail = ${JSON.stringify(fail ?? null)};
if (fail) { process.stderr.write(fail.stderr); process.exit(fail.code); }
const issues = ${JSON.stringify(issues)};
console.log(JSON.stringify(args[1] === 'list' ? issues : issues.find((i) => String(i.number) === args[2])));
`, bin);
  chmodSync(join(bin, 'gh'), 0o755);
  r.env.PATH = `${bin}${delimiter}${r.env.PATH}`;
  const run = (args: string[] = [], values: ImportValues = {}) => {
    const ctx = r.context();
    importCommand(ctx, ['github', ...args], values);
    return ctx.lines.join('\n');
  };
  const files = () => existsSync(join(r.dir, 'docs/tickets')) ? readdirSync(join(r.dir, 'docs/tickets')).sort() : [];
  const written = () => files().filter((file) => file.endsWith('.json')).map((file) => JSON.parse(r.read(`docs/tickets/${file}`)) as Record<string, unknown>);
  const calls = () => r.read('gh-calls.jsonl', r.root).trim().split('\n').map((line) => JSON.parse(line) as string[]);
  return Object.assign(r, { run, files, calls, written });
}

describe('mapping an issue', () => {
  const config = parseConfig({ project: { ticketPrefix: 'T' } });
  const map = (fields: Partial<Issue>) => mapIssue(config, issue(1, fields));
  const labels = (...names: string[]) => ({ labels: names.map((name) => ({ name })) });

  it('turns task lists into unchecked criteria and takes them out of what', () => {
    const mapped = map({ body: 'Intro.\r\n\r\n- [ ] first\r\n* [x] second\r\n\r\n```\r\n- [ ] an example\r\n```\r\n' });
    expect(mapped.criteria).toEqual([{ checked: false, text: 'first' }, { checked: false, text: 'second' }]);
    expect(mapped.what).toBe('Intro.\n\n```\n- [ ] an example\n```');
  });

  it('strips comments and unseen characters, and falls back to the title', () => {
    expect(map({ title: '  Two\nlines \u001b[2J', body: '<!-- hidden\n- [ ] not this -->\u202e' }))
      .toMatchObject({ title: 'Two lines [2J', what: 'Two lines [2J', criteria: [] });
    expect(map({ body: null }).what).toBe('Invented 1');
  });

  it('takes type and priority from labels that are configured words', () => {
    expect(map(labels('Chore', 'priority: p1'))).toMatchObject({ type: 'chore', priority: 'P1' });
    expect(map(labels('BUG', 'P2'))).toMatchObject({ type: 'bug', priority: 'P2' });
    expect(map(labels('defect', 'urgent'))).toMatchObject({ type: 'feature', priority: 'P3' });
  });
});

describe('factory import github', () => {
  it('writes drafts that neither next nor run takes', () => {
    const r = make([issue(7, { body: '- [ ] It exports one row.' }), issue(3)]);
    const said = r.run();
    expect(r.calls()).toEqual([['issue', 'list', '--state', 'open', '--json', 'number,title,body,labels,url', '--limit', '30']]);
    expect(said).toContain('Nothing runs a draft');
    expect(said).toContain('factory accept <id>');
    expect(r.written()).toMatchObject([
      { id: 'T-001', title: 'Invented 3', draft: true, status: 'backlog', epic: 'GitHub', source: { kind: 'github', url: url(3) }, recommended: { agent: 'claude' } },
      { id: 'T-002', criteria: [{ checked: false, text: 'It exports one row.' }], what: 'Invented 7' },
    ]);
    expect(r.read('docs/tickets/BOARD.md')).toContain('Invented 3 (draft)');
    const ctx = r.context();
    expect(selectTicket(ctx, openCheckout(ctx, {}), undefined)).toBeUndefined();
    expect(ctx.lines.join('\n')).toContain('factory accept T-001');
    expect(r.tickets('next')).toContain('Nothing in progress or ready');
    expect(r.tickets('show', 'T-001')).toContain(`## Source\n${url(3)}`);
  });

  it('skips on a rerun what any ticket already holds, closed ones too', () => {
    const r = make([issue(1), issue(2)]);
    r.run();
    r.tickets('move', 'T-001', 'wontfix');
    const before = r.files();
    const result = JSON.parse(r.run([], { json: true })) as unknown;
    expect(result).toEqual({ created: [], dryRun: false, skipped: [{ url: url(1), reason: 'already imported as T-001' }, { url: url(2), reason: 'already imported as T-002' }] });
    expect(r.files()).toEqual(before);
  });

  it('writes nothing on a dry run', () => {
    const r = make([issue(1)]);
    const before = r.files();
    expect(JSON.parse(r.run([], { 'dry-run': true, json: true, label: 'good first issue', limit: '5' })))
      .toEqual({ created: [{ id: null, title: 'Invented 1', url: url(1) }], skipped: [], dryRun: true });
    expect(r.calls()[0]!.slice(-4)).toEqual(['--limit', '5', '--label', 'good first issue']);
    expect(r.files()).toEqual(before);
  });

  it('reads named issues and says which are closed or pull requests', () => {
    const r = make([issue(1), issue(2, { state: 'CLOSED' }), issue(3, { url: url(3, 'pull') })]);
    const said = r.run(['#1', '2', '3', '1']);
    expect(r.calls().map((call) => call.slice(0, 3))).toEqual([['issue', 'view', '1'], ['issue', 'view', '2'], ['issue', 'view', '3']]);
    expect(said).toContain('#2 is closed');
    expect(said).toContain('#3 is a pull request');
    expect(r.written()).toHaveLength(1);
  });

  it('keeps shell syntax in an issue as plain text', () => {
    const nasty = '$(touch owned) `touch owned`; touch owned && echo "x | y"';
    const r = make([issue(1, { title: nasty, body: `${nasty}\n- [ ] ${nasty}` })]);
    r.run([], { label: nasty });
    expect(r.written()[0]).toMatchObject({ title: nasty, what: nasty, criteria: [{ text: nasty }] });
    expect(r.calls()[0]!.at(-1)).toBe(nasty);
    expect(r.exists('owned')).toBe(false);
    expect(r.read('docs/tickets/BOARD.md')).toContain('x \\| y');
  });

  it('says what to run when gh is missing or signed out', () => {
    const r = make([], { code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' });
    expect(() => r.run()).toThrow('gh is not signed in. Run gh auth login, then factory import github.');
    r.env.PATH = join(r.root, 'empty');
    expect(() => r.run()).toThrow(/gh CLI was not found.*gh auth login/);
  });

  it('passes on what else gh says, and checks its arguments', () => {
    const r = make([], { code: 1, stderr: 'no git remotes found\n' });
    expect(() => r.run()).toThrow(/no git remotes found\nCheck that gh repo view works/);
    expect(() => r.run(['twelve'])).toThrow('is not an issue number');
    expect(() => r.run(['1'], { label: 'x' })).toThrow('leave them out');
    expect(() => r.run([], { limit: '0' })).toThrow('--limit takes a number above 0');
  });

  it('is routed by the CLI', async () => {
    const r = make([issue(1)]);
    const made = await r.cli(['import', 'github', '--dry-run']);
    expect(made.status, made.out).toBe(0);
    expect(made.out).toContain('Would create a draft: Invented 1');
  });

  it('refuses to run an imported ticket, and keeps its title from the drafting agent', async () => {
    const r = make([issue(1, { title: 'Invented stranger text' })]);
    r.run();
    const named = await r.cli(['run', 'T-001']);
    expect(named.status).toBe(1);
    expect(named.out).toContain('T-001 is a draft.');
    const answer = { title: 'Another', type: 'feature', priority: 'P2', epic: 'Sample', what: 'Invented.', criteria: ['It is done.'], startHere: [], verify: [], dependsOn: [] };
    r.write('draft.json', JSON.stringify({ answer }), r.root);
    const made = await r.cli(['draft', 'Something', '--agent', 'stub'], { FACTORY_STUB: join(import.meta.dirname, 'helpers/draft-agent.mjs'), FACTORY_STUB_DRAFT: join(r.root, 'draft.json') });
    expect(made.status, made.out).toBe(0);
    expect(r.read('draft.json.prompt', r.root)).not.toContain('Invented stranger text');
  });
});
