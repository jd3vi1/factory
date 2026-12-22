/**
 * SessionStart hook: print the project's next ticket. Whatever goes wrong (no config, factory not
 * installed, a slow or failing command) it prints nothing and exits 0.
 */
/* global process, setTimeout, clearTimeout */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

const BUDGET_MS = 4000;
const MAX_CHARS = 4000;

/** The nearest folder with a config, without looking past the top of the repository. */
function findRoot(from) {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'factory.config.json'))) return dir;
    if (existsSync(join(dir, '.git')) || dirname(dir) === dir) return undefined;
  }
}

/** The words of `commands.tickets`, run without a shell. */
function ticketsCommand(root) {
  const configured = JSON.parse(readFileSync(join(root, 'factory.config.json'), 'utf8')).commands?.tickets;
  const words = typeof configured === 'string' ? configured.split(/\s+/).filter(Boolean) : [];
  return words.length ? words : ['factory'];
}

let running;
function stop() {
  if (!running?.pid) return;
  try {
    // The whole group: a package manager's children would otherwise hold the pipe open.
    process.kill(-running.pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
  running.stdout?.destroy();
}

/** `{ code, out }`; no code when it could not start or ran out of time. */
function run([command, ...args], root, milliseconds) {
  return new Promise((resolve) => {
    let out = '';
    const env = {
      ...process.env,
      PATH: `${join(root, 'node_modules', '.bin')}${delimiter}${process.env.PATH ?? ''}`,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      npm_config_loglevel: 'silent',
    };
    running = spawn(command, args, { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => {
      stop();
      resolve({ out: '' });
    }, milliseconds);
    running.stdout.setEncoding('utf8');
    running.stdout.on('data', (chunk) => {
      if (out.length < MAX_CHARS * 2) out += chunk;
    });
    running.on('error', () => {
      clearTimeout(timer);
      resolve({ out: '' });
    });
    running.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/** Drop the header lines package managers print above a script's own output. */
const clean = (out) => out.replace(/^(?:\s*\n|[>$] .*\n)+/, '').trim().slice(0, MAX_CHARS);

async function main() {
  // A run started by the runner already has its ticket in the prompt.
  if (process.env.FACTORY_RUN) return;
  const root = findRoot(process.cwd());
  if (!root) return;
  const tickets = ticketsCommand(root);
  const deadline = Date.now() + BUDGET_MS;
  let result = await run([...tickets, 'next', '--brief'], root, BUDGET_MS);
  // `next` is brief by default, so a version that rejects the flag still answers.
  if (result.code > 0) result = await run([...tickets, 'next'], root, Math.max(0, deadline - Date.now()));
  const text = result.code === 0 ? clean(result.out) : '';
  if (text) process.stdout.write(`This project's next ticket (from \`${tickets.join(' ')} next\`):\n\n${text}\n`);
}

process.on('SIGTERM', () => {
  stop();
  process.exit(0);
});
main().catch(() => {});
