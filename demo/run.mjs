/** Five tickets in a throwaway project, run by the real CLI, then checked by tests the agent never saw. */
/* global console, process */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { makeProject, projectEnv } from './project.mjs';
import { collect, format } from './report.mjs';
import { stubPlan } from './stub-plan.mjs';

const USAGE = 'Usage: node demo/run.mjs [--agent stub|claude|codex|agy] [--model <m>] [--effort <e>] [--budget <usd>] [--parallel <n>] [--mode pr|local|merge] [--keep] [--json]';
const STUB_NOTE = 'The stub agent is a script, not a model: it writes prepared answers. Its times, costs and pass rate mean nothing.';
const REPO = resolve(import.meta.dirname, '..');

function options() {
  const { values } = parseArgs({
    options: {
      agent: { type: 'string', default: 'stub' }, model: { type: 'string' }, effort: { type: 'string' }, budget: { type: 'string' },
      parallel: { type: 'string', default: '3' }, mode: { type: 'string', default: 'local' },
      keep: { type: 'boolean', default: false }, json: { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
    },
  });
  if (!['stub', 'claude', 'codex', 'agy'].includes(values.agent) || !['pr', 'local', 'merge'].includes(values.mode)) throw new Error(USAGE);
  // A real agent spends money, so it always has a ceiling.
  return { ...values, budget: values.budget ?? (values.agent === 'stub' ? undefined : '5') };
}

/** Node runs the sources directly from 22.18; an older one needs the build. */
function cliPath() {
  if (process.features.typescript) return join(REPO, 'src/cli.ts');
  const built = join(REPO, 'dist/cli.js');
  if (!existsSync(built)) throw new Error(`This Node cannot run TypeScript. Build first: npm run build (in ${REPO}).`);
  return built;
}

function stubEnv(root) {
  const plan = join(root, 'plan.json');
  writeFileSync(plan, JSON.stringify(stubPlan()));
  // Pointed at nothing, so that no real agent can start in a stub run.
  const none = join(root, 'no-agent');
  return { FACTORY_STUB: join(REPO, 'tests/helpers/stub-agent.mjs'), FACTORY_STUB_PLAN: plan, CLAUDE_BIN: none, CODEX_BIN: none, AGY_BIN: none };
}

function factoryRun(dir, env, values) {
  const args = [cliPath(), 'run', '--parallel', values.parallel, '--provider', values.agent];
  for (const name of ['model', 'effort', 'budget']) if (values[name] !== undefined) args.push(`--${name}`, values[name]);
  // With --json, stdout holds the results alone.
  const out = values.json ? 2 : 1;
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, args, { cwd: dir, env, stdio: ['ignore', out, 2] });
    const stop = () => child.kill('SIGTERM');
    process.on('SIGTERM', stop);
    child.once('error', fail);
    child.once('close', (code) => {
      process.off('SIGTERM', stop);
      done(code);
    });
  });
}

function print(values, results) {
  if (values.json) return console.log(JSON.stringify(results));
  console.log(`\n${format(results)}`);
  if (values.mode !== 'merge') console.log(`\n${results.totals.completed} branches ready for review${values.mode === 'pr' ? ', pushed to the local bare remote (no pull requests: it is not a Git host)' : ''}.`);
  for (const { id, heldBackOutput } of results.tickets) if (heldBackOutput) console.log(`\nHeld-back tests for ${id}:\n${heldBackOutput}`);
  if (values.agent === 'stub') console.log(`\n${STUB_NOTE}`);
}

async function demo(values, root) {
  const stub = values.agent === 'stub';
  const env = { ...projectEnv(root), ...stub && stubEnv(root) };
  const dir = makeProject(root, env, { mode: values.mode, stub });
  console.error(`Demo project: ${dir}`);
  if (stub) console.error(STUB_NOTE);
  const started = Date.now();
  const status = await factoryRun(dir, env, values);
  const { tickets, totals } = collect({ root, dir, env, agent: values.agent }, (Date.now() - started) / 1000);
  const ok = status === 0 && tickets.every(({ finished, heldBack }) => finished && heldBack === 'pass');
  return { agent: values.agent, stub, mode: values.mode, ok, runStatus: status, folder: root, kept: values.keep || !ok, tickets, totals };
}

async function main() {
  const values = options();
  if (values.help) return console.log(USAGE);
  // The only folder this script ever deletes.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-demo-')));
  // Ctrl-C reaches the run, which stops its agents; this process stays to say where their work is.
  process.on('SIGINT', () => {});
  let keep = true;
  try {
    const results = await demo(values, root);
    keep = results.kept;
    print(values, results);
    process.exitCode = results.ok ? 0 : 1;
  } finally {
    if (keep) console.error(`\nKept: ${join(root, 'work')}\nSee the runs: (cd ${join(root, 'work')} && node ${cliPath()} usage)\nDelete it with: rm -rf ${root}`);
    else rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
