/** Retries that continue the same session, and the quick check's own retry. */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claude } from '../src/providers/claude.ts';
import { codex } from '../src/providers/codex.ts';
import { tempRepo, type Repo, type RepoOptions } from './helpers/repo.ts';

const repos: Repo[] = [];
const make = (options?: RepoOptions) => {
  const repo = tempRepo(options);
  repos.push(repo);
  return repo;
};
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

const quickCheck = [{ name: 'quick', run: ['node', '-e', "process.exit(require('node:fs').existsSync('typo.txt') ? 1 : 0)"] }];
const prompt = (r: Repo, n: number) => r.read(`.cache/ticket-runs/T-001/attempt-${n}.prompt.txt`);
const outcomes = (r: Repo) => r.readTicket('T-001').agentUsage?.map(({ outcome }) => outcome);

describe.concurrent('retries', () => {
  it('give a failed quick check its own retry and continue the session with only the failure', async () => {
    const r = make({ config: { quickCheck } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'typo.txt': 'x' } }, { remove: ['typo.txt'], write: { 'bad.txt': 'x' } }, { remove: ['bad.txt'], write: { 'ok.txt': 'y' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(outcomes(r)).toEqual(['Quick check failed', 'Check failed', 'Check passed']);
    expect(prompt(r, 2)).toMatch(/^You are still working on ticket T-001/);
    expect(prompt(r, 3)).toContain('bad.txt is present');
    expect(prompt(r, 3)).not.toContain('Do the sample.');
  });

  it('stop when the quick check allowance is spent', async () => {
    const r = make({ config: { quickCheck, quickCheckRetries: 0 } });
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'typo.txt': 'x' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status).toBe(1);
    expect(run.out).toContain('failed the quick check');
    expect(outcomes(r)).toEqual(['Quick check failed']);
  });

  it('start a fresh session when resuming fails to start', async () => {
    const r = make();
    const id = r.ticket(1);
    r.plan({ [id]: [{ write: { 'bad.txt': 'x' } }, { noResume: true, remove: ['bad.txt'], write: { 'ok.txt': 'y' } }] });
    const run = await r.cli(['run', '--once']);
    expect(run.status, run.out).toBe(0);
    expect(run.out).toContain('Could not resume the session');
    expect(outcomes(r)).toEqual(['Check failed', 'Did not start', 'Check passed']);
    expect(prompt(r, 3)).toContain('Do the sample.');
  });
});

describe('session flags', () => {
  // A stand-in CLI that records its arguments and reports a session id.
  const dir = mkdtempSync(join(tmpdir(), 'factory-cli-'));
  // Named `codex` too, and first on the PATH: its limit reading spawns that name, not CODEX_BIN.
  const fake = join(dir, 'codex');
  const path = process.env.PATH;
  beforeAll(() => { process.env.PATH = `${dir}${delimiter}${path}`; });
  const argsFile = join(dir, 'args.json');
  writeFileSync(fake, `#!${process.execPath}
if (process.argv[2] === 'app-server') process.exit(0);
require('node:fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
console.log(JSON.stringify({ type: 'system', session_id: 's-1' }));
console.log(JSON.stringify({ type: 'thread.started', thread_id: 't-1' }));
`);
  chmodSync(fake, 0o755);
  const schemaPath = join(dir, 'schema.json');
  writeFileSync(schemaPath, '{}');
  const run = async (provider: typeof claude, extra: { resume?: string; keepSession?: boolean }) => {
    const output = await provider.run({ cwd: dir, prompt: 'go', model: { id: 'm' }, effort: 'low', schemaPath, env: { ...process.env, CLAUDE_BIN: fake, CODEX_BIN: fake }, ...extra });
    return { output, args: JSON.parse(readFileSync(argsFile, 'utf8')) as string[] };
  };
  afterAll(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });

  it('keeps and resumes a Claude session with the same flags', async () => {
    expect((await run(claude, {})).args).toContain('--no-session-persistence');
    const { output, args } = await run(claude, { resume: 's-0', keepSession: true });
    expect(args).not.toContain('--no-session-persistence');
    expect(args.join(' ')).toContain('--resume s-0');
    expect(output.sessionId).toBe('s-1');
  });

  it('resumes a Codex session by id', async () => {
    expect((await run(codex, {})).args).toContain('--ephemeral');
    const { args } = await run(codex, { resume: 't-0', keepSession: true });
    expect(args).toEqual(expect.arrayContaining(['exec', 'resume', 't-0', 'go']));
    expect(args).not.toContain('--ephemeral');
  });
});
