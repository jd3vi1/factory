/** A throwaway project: a tiny Node library, its tickets and a bare remote, all inside one folder. */
/* global process */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { ticketFile, ticketJson, tickets } from './tickets.mjs';

/** Invented, so that no commit carries the identity of whoever runs the demo. */
const AUTHOR = { name: 'Factory Demo', email: 'demo@example.invalid' };

/** The gate's first step: a module without a test of its own would pass `node --test` unchecked. */
const CHECK_TESTS = `import { existsSync, readdirSync } from 'node:fs';
const missing = readdirSync('src').filter((file) => file.endsWith('.js') && !existsSync('test/' + file.replace(/\\.js$/, '.test.js')));
if (missing.length) {
  console.log('No test file for: ' + missing.join(', ') + '. Add test/<name>.test.js for each.');
  process.exit(1);
}
`;

const config = ({ mode, stub }) => ({
  project: { name: 'textkit', ticketPrefix: 'T' },
  git: { mode },
  // Branches left for review would each rewrite the board and conflict, so those release after the merge.
  release: { when: mode === 'merge' ? 'in-run' : 'after-merge' },
  gate: [
    { name: 'tests-present', run: ['node', 'scripts/check-tests.mjs'] },
    { name: 'test', run: ['node', '--test', 'test/*.test.js'] },
  ],
  // The built-in guess per attempt would let three tickets at once use up a small budget before any ran.
  budget: { assume: 0.75 },
  ...stub && { runner: { keepAwake: false } },
});

const files = (options) => ({
  'factory.config.json': JSON.stringify(config(options), null, 2) + '\n',
  'package.json': JSON.stringify({ name: 'textkit', version: '0.0.0', private: true, type: 'module', scripts: { test: 'node --test test/*.test.js' } }, null, 2) + '\n',
  '.gitignore': '.cache/\n.claude/\n',
  'AGENTS.md': '# textkit\n\nSmall, dependency-free text helpers in plain JavaScript (ES modules). One module per file in `src/`, its tests in `test/` with `node:test`. Do not add dependencies.\n\nCheck: `npm test`.\n',
  'scripts/check-tests.mjs': CHECK_TESTS,
  // Something for the gate to pass on before any ticket is built.
  'src/pad.js': "export const pad = (value, width) => String(value).padStart(width, '0');\n",
  'test/pad.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { pad } from '../src/pad.js';\n\ntest('pads with zeros', () => assert.equal(pad(7, 3), '007'));\n",
  ...Object.fromEntries(tickets.map((ticket) => [ticketFile(ticket), ticketJson(ticket)])),
});

/** The environment for every command in the project: nothing of an outer run or repository leaks in. */
export function projectEnv(root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(FACTORY_|GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR)$|NODE_TEST_CONTEXT$)/.test(name)));
  return {
    ...env,
    PATH: `${join(root, 'bin')}${delimiter}${env.PATH}`,
    GIT_AUTHOR_NAME: AUTHOR.name, GIT_AUTHOR_EMAIL: AUTHOR.email,
    GIT_COMMITTER_NAME: AUTHOR.name, GIT_COMMITTER_EMAIL: AUTHOR.email,
  };
}

function write(dir, name, text) {
  mkdirSync(dirname(join(dir, name)), { recursive: true });
  writeFileSync(join(dir, name), text);
}

/** Returns the project's folder. Git settings are local to it, so the user's own are only read. */
export function makeProject(root, env, options) {
  const dir = join(root, 'work');
  const origin = join(root, 'origin.git');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  // No run of the demo reaches GitHub, whatever is installed and signed in.
  write(root, 'bin/gh', '#!/bin/sh\necho "the demo never talks to GitHub" >&2\nexit 1\n');
  chmodSync(join(root, 'bin/gh'), 0o755);
  mkdirSync(join(root, 'no-hooks'));
  const settings = {
    'user.name': AUTHOR.name, 'user.email': AUTHOR.email, 'commit.gpgsign': 'false', 'tag.gpgsign': 'false',
    'core.hooksPath': join(root, 'no-hooks'), 'core.autocrlf': 'false', 'gc.auto': '0', 'maintenance.auto': 'false',
  };
  git(root, 'init', '--quiet', '--bare', '--template=', '--initial-branch=main', origin);
  git(root, 'init', '--quiet', '--template=', '--initial-branch=main', dir);
  for (const repo of [dir, origin]) for (const [key, value] of Object.entries(settings)) git(repo, 'config', key, value);
  for (const [name, text] of Object.entries(files(options))) write(dir, name, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '--quiet', '-m', 'A small library and five tickets');
  git(dir, 'remote', 'add', 'origin', origin);
  git(dir, 'push', '--quiet', 'origin', 'main');
  return dir;
}
