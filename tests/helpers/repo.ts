/**
 * A throwaway project for tests: a Git repo with a config, tickets and a bare remote. Agents are the stub
 * provider, scripted by a plan; the real agent CLIs cannot be launched from here.
 */
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { loadConfig } from '../../src/config/load.ts';
import { createContext, type Context } from '../../src/context.ts';

export const CLI = resolve(import.meta.dirname, '../../src/cli.ts');
const STUB = resolve(import.meta.dirname, 'stub-agent.mjs');

export type Step = {
  write?: Record<string, string>;
  remove?: string[];
  status?: 'ready' | 'blocked' | 'approve' | 'changes';
  handoff?: string;
  question?: string;
  /** Fail at once when asked to resume, once. */
  noResume?: boolean;
  /** Leave the criteria unticked. */
  noTick?: boolean;
  /** Write the FACTORY_PORT_* variables to this file. */
  writePorts?: string;
  /** Wait this long, in milliseconds, after writing. */
  sleep?: number;
  /** Never finish. */
  hang?: boolean;
  /** Tokens spent so far, reported before anything else happens. */
  usage?: { input: number; cachedInput: number; output: number };
  /** Stop on a usage limit, after writing its files. */
  limit?: { resetsInSeconds?: number; message?: string };
  /** Write the agent's process id to this file. */
  writePid?: string;
  /** Write FACTORY_RUN, as the agent sees it, to this file. */
  writeEnv?: string;
  /** The ticket's file, when its name is not the fixtures' usual one. */
  ticketFile?: string;
  /** Exit with this code, without a result. */
  exit?: number;
};

export type RepoOptions = {
  /** Merged over the default config, one level deep. A key set to undefined is dropped. */
  config?: Record<string, unknown>;
  remote?: boolean;
  files?: Record<string, string>;
};

const LOG = [
  '# Progress', '', '## Current state', '', '| Field | Value |', '|---|---|', '| Version | `1.0.0` |', '',
  '## Log', '', '### 1.0.0 — 2026-01-01 — Start', '', '- Built: the start.', '',
].join('\n');

export const BASE_CONFIG = {
  project: { ticketPrefix: 'T' },
  paths: { log: 'LOG.md', logArchive: 'LOG-archive.md' },
  git: { mode: 'merge' },
  version: { source: 'package.json' },
  gate: [{ name: 'check', run: ['node', 'check.mjs'] }],
};

export function tempRepo({ config = {}, remote = true, files = {} }: RepoOptions = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-test-')));
  const dir = join(root, 'work');
  const origin = join(root, 'origin.git');
  const planFile = join(root, 'plan.json');
  mkdirSync(dir);

  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = (...args: string[]) => sh(dir, ...args);
  const identify = (cwd: string) => {
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']] as const) sh(cwd, 'config', key, value);
  };
  const write = (file: string, text: string, at = dir) => {
    mkdirSync(dirname(join(at, file)), { recursive: true });
    writeFileSync(join(at, file), text);
  };
  const read = (file: string, at = dir) => readFileSync(join(at, file), 'utf8');
  const commit = (message: string, at = dir) => {
    sh(at, 'add', '-A');
    sh(at, 'commit', '--quiet', '-m', message);
  };

  git('init', '--quiet', '--initial-branch=main');
  identify(dir);
  const merged: Record<string, unknown> = { ...BASE_CONFIG };
  for (const [key, value] of Object.entries(config)) {
    const base = merged[key];
    if (value === undefined) delete merged[key];
    else merged[key] = base && typeof value === 'object' && !Array.isArray(value) ? { ...base as object, ...value } : value;
  }
  write('factory.config.json', JSON.stringify(merged, null, 2));
  write('package.json', '{\n  "name": "sample",\n  "version": "1.0.0",\n  "private": true\n}\n');
  write('LOG.md', LOG);
  write('check.mjs', "import { existsSync } from 'node:fs';\nif (existsSync('bad.txt')) { console.log('bad.txt is present'); process.exit(1); }\n");
  for (const [file, text] of Object.entries(files)) write(file, text);
  commit('base');
  if (remote) {
    sh(root, 'init', '--quiet', '--bare', '--initial-branch=main', 'origin.git');
    git('remote', 'add', 'origin', origin);
    git('push', '--quiet', 'origin', 'main');
  }

  // No test reaches a real gh: a failing one comes first on the PATH.
  write('gh', '#!/bin/sh\nexit 1\n', join(root, 'nogh'));
  chmodSync(join(root, 'nogh', 'gh'), 0o755);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${join(root, 'nogh')}${delimiter}${process.env.PATH}`,
    NO_COLOR: '1',
    FACTORY_STUB: STUB,
    FACTORY_STUB_PLAN: planFile,
    CLAUDE_BIN: join(root, 'no-claude'),
    CODEX_BIN: join(root, 'no-codex'),
    AGY_BIN: join(root, 'no-agy'),
  };
  delete env.FACTORY_WORKTREE;
  delete env.FACTORY_RELOADED;
  delete env.FACTORY_SESSION;
  delete env.FACTORY_UNATTENDED;

  return {
    root, dir, origin, env, git, sh, identify, write, read, commit,
    exists: (file: string, at = dir) => existsSync(join(at, file)),
    remoteGit: (...args: string[]) => sh(origin, ...args),
    /** Write and commit a ticket that the stub runs. */
    ticket(number: number, fields: Record<string, unknown> = {}) {
      const id = `T-${String(number).padStart(3, '0')}`;
      write(`docs/tickets/${id}-sample.json`, JSON.stringify({
        id, title: `Sample ${number}`, type: 'feature', status: 'ready', priority: 'P2', epic: 'Sample', created: '2026-01-01',
        what: 'Do the sample.', criteria: [{ checked: false, text: 'It is done.' }],
        recommended: { agent: 'stub', model: 'echo', why: 'Tests.' }, ...fields,
      }, null, 2) + '\n');
      commit(`ticket ${id}`);
      if (remote) git('push', '--quiet', 'origin', 'main');
      return id;
    },
    readTicket(id: string, at = dir) {
      return JSON.parse(read(`docs/tickets/${id}-sample.json`, at)) as { question?: string; answer?: string; status: string; version?: string; agentUsage?: { outcome: string; stopReason?: string }[]; notes?: { text: string }[] };
    },
    /** What the stub does, ticket by ticket, one step a run. */
    plan(plan: Record<string, Step[]>) {
      writeFileSync(planFile, JSON.stringify(plan));
    },
    /** Asynchronous, so tests in one file can run side by side. */
    cli(args: string[], extra: NodeJS.ProcessEnv = {}, cwd = dir): Promise<{ status: number | null; stdout: string; out: string }> {
      return new Promise((resolve) => {
        const child = execFile(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 60_000, env: { ...env, ...extra } }, (_error, stdout, stderr) => {
          resolve({ status: child.exitCode, stdout, out: stripVTControlCharacters(`${stdout}${stderr}`) });
        });
        child.stdin?.end();
      });
    },
    /** An in-process context whose messages are collected. */
    context(): Context & { lines: string[] } {
      const lines: string[] = [];
      const ctx = createContext(dir, loadConfig(dir), env);
      return Object.assign(ctx, { lines, log: (line: string) => { lines.push(line); } });
    },
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

export type Repo = ReturnType<typeof tempRepo>;
