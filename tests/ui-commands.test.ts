/** What the board does beyond changing one ticket, with the stub agent, a scripted `gh` and no network. */
import { chmodSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startUi, type Ui } from '../src/ui/server.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

let repo: Repo;
let ui: Ui | undefined;
afterEach(async () => {
  await ui?.close();
  ui = undefined;
  repo.done();
});

function project(config: RepoOptions['config'] = {}): Repo {
  repo = tempRepo({ remote: false, config: { git: { mode: 'local' }, release: { when: 'after-merge' }, ...config }, files: { '.gitignore': '.factory/\n.cache/\n.claude/\n' } });
  return repo;
}
const serve = async () => (ui = await startUi(repo.context(), { port: 0 }));

type Said = { status: number; message?: string; error?: string; id?: string; job?: number };
async function post(body: unknown): Promise<Said> {
  const origin = `http://127.0.0.1:${ui!.port}`;
  const response = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui!.key! }, body: JSON.stringify(body) });
  return { status: response.status, ...await response.json() as Omit<Said, 'status'> };
}
const read = async <T>(path: string) => {
  const response = await fetch(`http://127.0.0.1:${ui!.port}${path}`);
  return { status: response.status, data: await response.json() as T };
};
const jobs = () => ui!.jobs.list(repo.context());
const command = (said: Said) => jobs().find(({ id }) => id === said.job)!.command;
const ended = (said: Said, state: string) => expect.poll(() => jobs().find(({ id }) => id === said.job)!.state, { timeout: 45_000, interval: 100 }).toBe(state);
/** A file that starts with `#!` and is run as such. */
const script = (file: string, text: string, at = repo.dir) => {
  repo.write(file, text, at);
  chmodSync(join(at, file), 0o755);
};
const fields = { title: 'An invented title', type: 'bug', priority: 'P1', epic: 'Page', what: 'Do it.', criteria: ['One'] };

describe('ui draft', () => {
  const answer = { title: 'Invented draft', type: 'feature', priority: 'P2', epic: 'Sample', what: 'Invented.', criteria: ['It is done.'], startHere: [], verify: [], dependsOn: [] };

  it('hands what was typed to the agent, though it looks like an option', async () => {
    project();
    repo.write('draft.json', JSON.stringify({ answer }), repo.root);
    repo.env.FACTORY_STUB = join(import.meta.dirname, 'helpers/draft-agent.mjs');
    repo.env.FACTORY_STUB_DRAFT = join(repo.root, 'draft.json');
    await serve();
    const text = '--edit=T-999 --help';
    const said = await post({ action: 'draft', text, agent: 'stub', epic: '--type=bug', type: 'chore' });
    expect(said).toMatchObject({ status: 200, message: expect.stringContaining('Nothing is built') as string });
    expect(command(said)).toBe(`factory draft --agent=stub --epic=--type=bug --type=chore -- ${JSON.stringify(text)}`);
    await ended(said, 'finished');
    expect(repo.read('draft.json.prompt', repo.root)).toContain(`The request: ${text}`);
    const made = JSON.parse(repo.read('docs/tickets/T-001-invented-draft.json')) as object;
    expect(made).toMatchObject({ draft: true, epic: '--type=bug', type: 'chore' });

    const again = await post({ action: 'draft', text: '-h', edit: 'T-001', agent: 'stub', effort: 'low' });
    expect(command(again)).toContain('--agent=stub/echo/low --edit=T-001 -- -h');
    await ended(again, 'finished');
    expect(repo.read('draft.json.prompt', repo.root)).toContain('The change asked for: -h');
  });

  it('refuses what cannot be drafted, and starts nothing', async () => {
    project();
    repo.ticket(1);
    await serve();
    for (const [body, status, words] of [
      [{ text: '' }, 400, 'text'],
      [{ text: 'x', type: 'poem' }, 400, 'Type must be one of'],
      [{ text: 'x', agent: 'nobody' }, 400, 'must be one of'],
      [{ text: 'x', agent: 'claude', model: 'opsu' }, 400, 'opsu'],
      [{ text: 'x', edit: 'T-009' }, 404, 'no ticket T-009'],
      [{ text: 'x', edit: 'T-001' }, 409, 'not an open draft'],
      [{ text: 'x', extra: 1 }, 400, 'extra'],
    ] as const) expect(await post({ action: 'draft', ...body })).toMatchObject({ status, error: expect.stringContaining(words) as string });
    expect(jobs()).toEqual([]);
  });

  it('refuses while nothing would check the work', async () => {
    project({ gate: [] });
    await serve();
    expect(await post({ action: 'draft', text: 'x' })).toMatchObject({ status: 409, error: expect.stringContaining('"gate" is empty') as string });
  });
});

describe('ui merge, release and checks', () => {
  it('merges only what waits to be merged, one merge or release at a time', async () => {
    project();
    repo.ticket(1);
    repo.ticket(2);
    repo.git('checkout', '--quiet', '-b', 'stub/T-001');
    repo.ticket(1, { status: 'done', criteria: [{ checked: true, text: 'Works' }] });
    repo.git('checkout', '--quiet', 'main');
    await serve();
    expect(await post({ action: 'merge', ids: ['T-002'], release: false })).toMatchObject({ status: 409, error: 'T-002 is not waiting to be merged.' });
    expect(await post({ action: 'merge', ids: ['T-009'], release: false })).toMatchObject({ status: 404 });
    expect(await post({ action: 'merge', ids: [], release: false })).toMatchObject({ status: 400 });
    const said = await post({ action: 'merge', ids: ['T-001', 'T-001'], release: true });
    expect(said).toMatchObject({ status: 200, message: 'Merging T-001, then releasing.' });
    expect(command(said)).toBe('factory merge T-001 --release');
    expect(jobs()[0]).toMatchObject({ kind: 'merge', ids: ['T-001'] });
    // Asked again before it can have ended: the server answers from the same job list.
    for (const body of [{ action: 'merge', ids: ['T-001'], release: false }, { action: 'release' }]) {
      const again = await post(body);
      if (again.status !== 200) expect(again.error).toContain('is already running');
    }
  });

  it('runs the gate and a focused check, and releases', async () => {
    project({ gate: [{ name: 'slow', run: ['node', '-e', 'setTimeout(() => {}, 3000)'] }], verify: { commands: { unit: { run: ['node', 'check.mjs'] } } } });
    await serve();
    const gate = await post({ action: 'gate' });
    expect(command(gate)).toBe('factory gate');
    expect(await post({ action: 'gate' })).toMatchObject({ status: 409, error: expect.stringContaining('factory gate is already running') as string });
    const verify = await post({ action: 'verify', kind: 'unit', args: ['--only', 'a b'] });
    expect(command(verify)).toBe('factory verify unit --only "a b"');
    const release = await post({ action: 'release' });
    expect(command(release)).toBe('factory release');
    for (const said of [gate, verify, release]) await ended(said, 'finished');
    expect(await post({ action: 'verify', kind: '--help', args: [] })).toMatchObject({ status: 400, error: 'The focused checks are unit.' });
  });

  it('refuses what this project has not set up', async () => {
    project({ release: { when: 'in-run' }, gate: [] });
    await serve();
    for (const [body, words] of [
      [{ action: 'release' }, '"when": "after-merge"'],
      [{ action: 'gate' }, '"gate" is empty'],
      [{ action: 'verify', kind: 'unit', args: [] }, 'verify.commands'],
      [{ action: 'verify-main' }, '"afterRelease" is empty'],
      [{ action: 'notify' }, 'FACTORY_NTFY_URL'],
      [{ action: 'sync' }, 'no Git remote called origin'],
    ] as const) expect((await post(body)).error).toContain(words);
    expect(jobs()).toEqual([]);
    expect((await read<object>('/api/commands')).data).toMatchObject({ gate: [], verify: [], afterRelease: [], releases: false, notifies: false, issues: true });
  });

  it('checks main and says what is set up', async () => {
    project({ afterRelease: [{ name: 'slow', run: ['node', 'check.mjs'] }], verify: { commands: { unit: { run: ['node', 'check.mjs'] } } }, notify: { run: ['node', '-e', 'require("fs").writeFileSync(".factory/told", process.env.FACTORY_EVENT)'] } });
    repo.write('.factory/.keep', '');
    await serve();
    expect((await read<object>('/api/commands')).data).toEqual({ gate: ['check'], verify: ['unit'], afterRelease: ['slow'], releases: true, remote: null, notifies: true, designs: false, issues: true });
    const said = await post({ action: 'verify-main' });
    expect(command(said)).toBe('factory verify-main');
    await ended(said, 'finished');
    expect(await post({ action: 'notify' })).toMatchObject({ status: 200, message: 'Sent a test notice.' });
    expect(repo.read('.factory/told')).toBe('test');
  });
});

describe('ui review list', () => {
  it('adds to the ticket where its newest record is', async () => {
    project();
    repo.ticket(1);
    repo.ticket(2);
    const tree = join(repo.dir, '.claude/worktrees/ticket-T-002');
    repo.git('worktree', 'add', '--quiet', '-b', 'stub/T-002', tree);
    await serve();
    for (const id of ['T-001', 'T-002']) expect(await post({ action: 'review-add', id, path: '-out.txt', what: 'The text' })).toMatchObject({ status: 200 });
    const review = [{ path: '-out.txt', what: 'The text' }];
    expect(repo.readTicket('T-001')).toMatchObject({ review });
    expect(repo.readTicket('T-002', tree)).toMatchObject({ review });
    expect(repo.readTicket('T-002')).not.toHaveProperty('review');
    expect(await post({ action: 'review-add', id: 'T-009', path: 'a', what: 'b' })).toMatchObject({ status: 404 });
    expect(await post({ action: 'review-add', id: 'T-001', path: 'a\nb', what: 'b' })).toMatchObject({ status: 400 });
  });
});

describe('ui import', () => {
  const url = (number: number) => `https://github.com/o/r/issues/${number}`;
  const issues = [12, 15].map((number) => ({ number, title: `Invented ${number}`, body: 'Invented body.', labels: [], url: url(number), state: 'OPEN' }));
  const fakeGh = (body: string) => {
    script('gh', `#!${process.execPath}\n${body}\n`, join(repo.root, 'bin'));
    repo.env.PATH = `${join(repo.root, 'bin')}${delimiter}${repo.env.PATH}`;
  };

  it('lists the open issues, marks those already here and imports the chosen ones', async () => {
    project();
    repo.ticket(1, { title: 'Here already', source: { kind: 'github', url: url(12) } });
    fakeGh(`const all = ${JSON.stringify(issues)}; const args = process.argv.slice(2);
console.log(JSON.stringify(args[1] === 'list' ? all : all.find((one) => String(one.number) === args[2])));`);
    await serve();
    expect((await read<object>('/api/issues?label=bug')).data).toEqual({ issues: [
      { number: 12, title: 'Here already', state: 'exists', ticket: 'T-001' }, { number: 15, title: 'Invented 15', state: 'new', ticket: null },
    ] });
    const said = await post({ action: 'import', numbers: [15], label: 'bug' });
    expect(command(said)).toBe('factory import github 15');
    await ended(said, 'finished');
    expect(JSON.parse(repo.read('docs/tickets/T-002-invented-15.json'))).toMatchObject({ draft: true });
    const labelled = await post({ action: 'import', numbers: [], label: '--limit=1' });
    expect(command(labelled)).toBe('factory import github --label=--limit=1');
    await ended(labelled, 'finished');
    for (const numbers of [[], [0], [1.5], ['12']]) expect((await post({ action: 'import', numbers })).status).toBe(400);
  });

  it('says what to do when gh is signed out or missing', async () => {
    project();
    fakeGh("process.stderr.write('gh auth login'); process.exit(4);");
    await serve();
    expect(await read<object>('/api/issues')).toMatchObject({ status: 409, data: { error: expect.stringContaining('gh is not signed in') as string } });
    repo.env.PATH = join(repo.root, 'empty');
    await ui!.close();
    // Git must still be found: only `gh` is missing here.
    script('git', '#!/bin/sh\nPATH=/usr/bin:/bin exec git "$@"\n', join(repo.root, 'empty'));
    await serve();
    expect((await read<{ issues: boolean }>('/api/commands')).data.issues).toBe(false);
    for (const said of [await post({ action: 'import', numbers: [1] }), (await read<Said>('/api/issues')).data]) expect(said.error).toContain('gh CLI was not found');
  });
});

describe('ui new tickets', () => {
  const card = (id: string) => read<{ dependsOn: string[]; fingerprint: string; recommended: object }>(`/api/ticket?id=${id}`).then(({ data }) => data);

  it('takes what a ticket waits for, and refuses loops and unknown ones', async () => {
    project();
    repo.ticket(1);
    repo.ticket(2, { dependsOn: ['T-001'] });
    await serve();
    expect(await post({ action: 'create', ...fields, ready: true, dependsOn: ['T-009'] })).toMatchObject({ status: 400, error: 'There is no ticket T-009 to depend on.' });
    expect(await post({ action: 'create', ...fields, ready: true, dependsOn: ['T-002', 'T-002'] })).toMatchObject({ status: 200, id: 'T-003' });
    expect((await card('T-003')).dependsOn).toEqual(['T-002']);
    const edit = async (id: string, dependsOn?: string[]) => post({ action: 'edit', id, version: (await card(id)).fingerprint, ...fields, ...dependsOn && { dependsOn } });
    expect(await edit('T-001', ['T-001'])).toMatchObject({ status: 400, error: 'T-001 cannot depend on itself.' });
    expect(await edit('T-001', ['T-003'])).toMatchObject({ status: 400, error: 'T-003 already waits for T-001, so T-001 cannot wait for T-003.' });
    // Left out, it stays; empty, it goes.
    expect((await edit('T-002')).status).toBe(200);
    expect((await card('T-002')).dependsOn).toEqual(['T-001']);
    expect((await edit('T-002', [])).status).toBe(200);
    expect((await card('T-002')).dependsOn).toEqual([]);
  });

  it('recommends who was chosen, and the default agent otherwise', async () => {
    project();
    await serve();
    await post({ action: 'create', ...fields, ready: false });
    await post({ action: 'create', ...fields, ready: false, agent: 'stub', effort: 'low' });
    expect((await card('T-001')).recommended).toMatchObject({ agent: 'claude', why: 'The default agent.' });
    expect((await card('T-002')).recommended).toEqual({ agent: 'stub', model: 'echo', effort: 'low', why: 'Chosen on the board.' });
    expect((await post({ action: 'create', ...fields, ready: false, agent: 'nobody' })).status).toBe(400);
  });
});

describe('ui run options', () => {
  it('passes waiting, retries and unattended to the run', async () => {
    project();
    repo.ticket(1);
    repo.plan({ 'T-001': [{ write: { 'one.txt': '1' } }] });
    await serve();
    const said = await post({ action: 'run', ids: ['T-001'], parallel: 1, unattended: true, wait: true, retries: 0, budget: 5 });
    expect(said.message).toBe('Started T-001.');
    expect(jobs()[0]!.command).toBe('factory run T-001 --unattended --budget 5 --retries 0 --wait');
    await expect.poll(() => jobs()[0]!.state, { timeout: 45_000, interval: 100 }).toBe('finished');
  });

  it('keeps a plain run as it was, and refuses what cannot combine', async () => {
    project();
    repo.ticket(1);
    repo.ticket(2);
    repo.git('worktree', 'add', '--quiet', '-b', 'stub/T-002', join(repo.dir, '.claude/worktrees/ticket-T-002'));
    repo.plan({ 'T-001': [{ write: { 'one.txt': '1' } }] });
    await serve();
    const run = { action: 'run', ids: ['T-001'], parallel: 1 };
    expect(await post({ ...run, unattended: true, parallel: 2 })).toMatchObject({ status: 400, error: expect.stringContaining('one ticket at a time') as string });
    expect(await post({ ...run, ids: ['T-002'], unattended: true, agent: 'claude' })).toMatchObject({ status: 400, error: expect.stringContaining('cannot hand T-002') as string });
    for (const retries of [-1, 4, 1.5]) expect((await post({ ...run, retries })).status).toBe(400);
    repo.git('checkout', '--quiet', '-b', 'aside');
    expect((await post({ ...run, unattended: true })).error).toContain('git switch main');
    repo.git('checkout', '--quiet', 'main');
    expect(jobs()).toEqual([]);
    await post({ ...run, unattended: false, wait: false });
    expect(jobs()[0]!.command).toBe('factory run T-001 --rerun --parallel 1');
    await expect.poll(() => jobs()[0]!.state, { timeout: 45_000, interval: 100 }).toBe('finished');
  });
});

describe('ui design tickets', () => {
  it('makes one for the ticket that needs it, or for all of them', async () => {
    project({ designs: { folder: 'designs', command: 'export' } });
    const criteria = (name: string) => [{ checked: false, text: `The design is exported to designs/${name}/.` }];
    repo.ticket(1, { criteria: criteria('home') });
    repo.ticket(2, { criteria: criteria('shop') });
    await serve();
    const shown = async (id: string) => (await read<{ can: string[]; waitingOn: string[]; draws: string | null }>(`/api/ticket?id=${id}`)).data;
    expect((await shown('T-001')).can).toContain('design');
    expect(await post({ action: 'design', id: 'T-001', text: 'Mind the phone' })).toMatchObject({ status: 200, id: 'T-003' });
    expect(await shown('T-003')).toMatchObject({ draws: 'designs/home/' });
    expect((await shown('T-003')).can).toContain('run');
    expect((await shown('T-003')).can).not.toContain('design');
    expect((await shown('T-001')).waitingOn).toEqual(['T-003']);
    // Asked for once is enough.
    expect((await shown('T-001')).can).not.toContain('design');
    expect(await post({ action: 'design', id: 'T-001' })).toMatchObject({ status: 409 });
    expect(await post({ action: 'design' })).toMatchObject({ status: 200, id: 'T-004' });
    expect(await post({ action: 'design' })).toMatchObject({ status: 200, message: 'No open ticket is missing its design.' });
  });
});
