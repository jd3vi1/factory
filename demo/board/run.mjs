/**
 * An example board to try everything on: `node demo/board/run.mjs`. The project is invented, its agents are a script,
 * and it lives in this repository's ignored .cache folder. `--reset` starts it over.
 */
/* global console, process */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { FILES, SUMMARY, tickets } from './tickets.mjs';

const root = resolve(import.meta.dirname, '../..');
// Node 22.18 and later read TypeScript as it is; before that the build is needed.
const cli = join(root, process.features.typescript ? 'src/cli.ts' : 'dist/cli.js');
const { values } = parseArgs({ options: { reset: { type: 'boolean' }, folder: { type: 'string', default: join(root, '.cache', 'example-board') }, port: { type: 'string' }, open: { type: 'boolean' }, 'no-ui': { type: 'boolean' } } });
const dir = resolve(values.folder);
const marker = join(dir, '.git', 'factory-example');

const inherited = Object.entries(process.env).filter(([name]) => !/^(FACTORY_|GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$|NODE_TEST_CONTEXT$)/.test(name));
const env = {
  ...Object.fromEntries(inherited),
  // Invented, so that no commit carries the identity of whoever runs this.
  GIT_AUTHOR_NAME: 'Example', GIT_AUTHOR_EMAIL: 'example@example.invalid', GIT_COMMITTER_NAME: 'Example', GIT_COMMITTER_EMAIL: 'example@example.invalid',
  ...Object.fromEntries(['claude', 'codex', 'agy'].map((name) => [`${name.toUpperCase()}_BIN`, join(dir, '.git', 'bin', name)])),
};
const git = (...args) => execFileSync('git', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'inherit'] });
const write = (name, text) => {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
};
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function build() {
  mkdirSync(dir, { recursive: true });
  git('init', '--quiet', '--template=', '--initial-branch=main', dir);
  for (const [key, value] of [['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null'], ['user.name', 'Example'], ['user.email', 'example@example.invalid']]) git('config', key, value);
  write('.git/factory-example', '');
  for (const name of ['claude', 'codex', 'agy']) {
    write(`.git/bin/${name}`, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, 'agent.mjs')}' ${name} "$@"\n`);
    chmodSync(join(dir, '.git/bin', name), 0o755);
  }
  write('.gitignore', '.cache/\n.claude/\n');
  write('package.json', json({ name: 'corner-shop', version: '0.1.1', private: true, type: 'module' }));
  write('factory.config.json', json({
    project: { name: 'Corner shop (example)', ticketPrefix: 'T' },
    plainWords: true, git: { mode: 'local' }, release: { when: 'after-merge' }, designs: { folder: 'designs', command: 'npm run export-design' },
    gate: [{ name: 'test', run: ['node', '--test', 'test/*.test.js'] }], runner: { keepAwake: false },
  }));
  for (const [name, text] of Object.entries(FILES)) write(name, text);
  for (const { file, ticket } of tickets) write(file, json(ticket));
  // The guide, the ticket list and the ignore entries, as `init` would have left them. It exits 1 over what it only reports.
  spawnSync(process.execPath, [cli, 'doctor', '--fix'], { cwd: dir, env, stdio: 'ignore' });
  git('add', '-A');
  git('commit', '--quiet', '-m', 'An invented shop');
  for (const { id, file, ticket, branch } of tickets.filter((one) => one.branch)) {
    git('switch', '--quiet', '-c', `${ticket.recommended.agent}/${id}`);
    for (const [name, text] of Object.entries(branch.files)) write(name, text);
    write(file, json(branch.ticket));
    git('add', '-A');
    git('commit', '--quiet', '-m', `Work on ${id}`);
    git('switch', '--quiet', 'main');
  }
  const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  for (const { id } of tickets.filter(({ died }) => died)) {
    // No process has this number.
    write(`.cache/ticket-runs/${id}/status.json`, json({ ticket: id, provider: 'claude', model: 'claude-sonnet-5-6', pid: 2_147_483_646, startedAt: ago(75), lastOutputAt: ago(72), phase: 'agent', branch: `claude/${id}`, worktree: dir }));
  }
  write('.cache/ticket-runs/sessions/example/summary.json', json(SUMMARY));
  const reset = (hours) => Math.round(Date.now() / 1000 + hours * 3600);
  write('.git/factory-limits-agy.json', json({ capturedAt: ago(190), windows: [{ name: 'weekly', minutes: 10_080, usedPercent: 71, resetsAt: reset(100) }] }));
}

if (existsSync(dir) && !existsSync(marker)) {
  console.error(`${dir} is not an example board, so it is left alone. Choose another place with --folder <path>.`);
  process.exit(1);
}
if (values.reset) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (!existsSync(dir)) build();

console.log(`Example project: ${dir}\nIts agents are a script: runs are free and their costs are made up. Start over with: npm run example -- --reset`);
if (!values['no-ui']) {
  const args = [cli, 'ui', ...(values.port ? ['--port', values.port] : []), ...(values.open ? ['--open'] : [])];
  // Ctrl-C reaches both; the board ends by itself.
  process.on('SIGINT', () => {});
  const child = spawn(process.execPath, args, { cwd: dir, env, stdio: 'inherit' });
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  child.on('exit', (code) => { process.exitCode = code ?? 1; });
}
