/** Work out what a project is from the files in it, without running any of its code. */
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultExec, findExecutable, isObject, readJsonObject, readText, type Json } from './system.ts';

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'uv' | 'poetry' | 'pip' | 'cargo' | 'go';
export type Stack = 'node' | 'python' | 'rust' | 'go';
export type Report = 'vitest-json' | 'junit' | 'plain';
export type GateStep = { name: string; run: string[]; report?: Report; rerunTimeouts?: boolean };

export type Detected = {
  root: string;
  /** Whether `root` is inside a Git work tree. */
  git: boolean;
  /** Every stack found, the primary one first. */
  stacks: Stack[];
  packageManager?: PackageManager;
  install?: string[];
  /** Never empty: with nothing to run it is `git diff --check`, and `warnings` says so. */
  gate: GateStep[];
  /** The typecheck and lint steps of the gate. */
  quickCheck: (GateStep & { maxSeconds?: number })[];
  /** Focused checks: the agent adds the files to these commands. */
  verify: Record<string, { run: string[] }>;
  testRunner?: 'vitest' | 'jest' | 'pytest' | 'cargo' | 'go' | 'other';
  report: Report;
  mainBranch: string;
  remote?: string;
  github: boolean;
  gh: boolean;
  /** A version file, or `none`. */
  versionSource: string;
  ports: { reserved: number[]; probe: Record<string, number> };
  guides: { agents: boolean; claude: boolean };
  /** Agent CLIs found on PATH. */
  agents: string[];
  warnings: string[];
};

export type DetectOptions = { env?: NodeJS.ProcessEnv };

type StackFacts = {
  packageManager: PackageManager;
  install?: string[];
  steps: GateStep[];
  verify: Record<string, { run: string[] }>;
  testRunner?: Detected['testRunner'];
  /** Runs the tests that `{changed}` files can affect. */
  changedTests?: string[];
  versionSource?: string;
};

export function detect(root: string, options: DetectOptions = {}): Detected {
  const dir = resolve(root);
  const env = options.env ?? process.env;
  const warnings: string[] = [];
  const has = (file: string) => existsSync(join(dir, file));
  const found: [Stack, StackFacts][] = [];

  if (has('package.json')) {
    const pkg = readJsonObject(join(dir, 'package.json'));
    if (pkg) found.push(['node', nodeFacts(dir, pkg)]);
    else warnings.push('package.json is not valid JSON, so its scripts were not read.');
  }
  if (['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'].some(has)) {
    found.push(['python', pythonFacts(dir, env, warnings)]);
  }
  if (has('Cargo.toml')) found.push(['rust', rustFacts(dir)]);
  if (has('go.mod')) found.push(['go', goFacts()]);

  const [primary] = found;
  const gate: GateStep[] = [];
  const verify: Detected['verify'] = {};
  for (const [stack, facts] of found) {
    const rename = (name: string, taken: boolean) => (taken ? `${name}-${stack}` : name);
    for (const step of facts.steps) gate.push({ ...step, name: rename(step.name, gate.some((s) => s.name === step.name)) });
    for (const [name, command] of Object.entries(facts.verify)) verify[rename(name, name in verify)] = command;
  }
  if (found.length > 1) warnings.push(`Found ${found.map(([stack]) => stack).join(' and ')}: the gate runs both, but only ${primary![0]} dependencies are installed in new worktrees.`);
  if (!gate.length) {
    gate.push({ name: 'whitespace', run: ['git', 'diff', '--check'] });
    warnings.push('No typecheck, lint, build or test command found. The gate only checks for whitespace errors, so it will pass almost anything: add your checks to "gate" in factory.config.json.');
  } else if (!found.some(([, facts]) => facts.testRunner)) {
    warnings.push('No tests found: add a test step to "gate" in factory.config.json when the project has some.');
  }

  const testStep = gate.find((step) => step.report);
  const git = repoFacts(dir, env, warnings);
  const versionSource = found.map(([, facts]) => facts.versionSource).find(Boolean)
    ?? (has('VERSION') ? 'VERSION' : 'none');

  const agents = ['claude', 'codex', 'opencode'].filter((name) => findExecutable(name, dir, env));
  if (agents[0] === 'opencode') warnings.push('Only OpenCode was found, so tickets are built with its free models, which send your code to their providers through opencode.ai. For another model, see agents.models.opencode in factory.config.json.');

  return {
    root: dir,
    stacks: found.map(([stack]) => stack),
    packageManager: primary?.[1].packageManager,
    install: primary?.[1].install,
    gate,
    quickCheck: [
      ...gate.filter((step) => /^(typecheck|lint)(-|$)/.test(step.name)),
      // The tests the changed files can affect, unless there are too many to be quick.
      ...found.flatMap(([, facts]) => (facts.changedTests ? [{ name: 'changed-tests', run: facts.changedTests, maxSeconds: 60 }] : [])),
    ],
    verify,
    testRunner: found.map(([, facts]) => facts.testRunner).find(Boolean),
    report: testStep?.report ?? 'plain',
    ...git,
    versionSource,
    ports: portFacts(dir),
    guides: { agents: has('AGENTS.md'), claude: has('CLAUDE.md') },
    agents,
    warnings,
  };
}

function repoFacts(dir: string, env: NodeJS.ProcessEnv, warnings: string[]) {
  const git = (...args: string[]) => {
    const result = defaultExec('git', args, dir);
    return result.status === 0 ? result.stdout.trim() : '';
  };
  const inside = git('rev-parse', '--is-inside-work-tree') === 'true';
  if (!inside) warnings.push('This folder is not a Git repository. Run `git init` and commit before running tickets.');
  const remotes = inside ? git('remote').split('\n').filter(Boolean) : [];
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  const originHead = remote ? git('symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`) : '';
  const current = inside ? git('symbolic-ref', '--short', 'HEAD') : '';
  const mainBranch = originHead.slice(originHead ? remote!.length + 1 : 0) || current || 'main';
  if (!originHead && !['main', 'master'].includes(mainBranch)) {
    warnings.push(`Took "${mainBranch}", the current branch, as the main branch. If that is wrong, set "git.main" in factory.config.json.`);
  }
  const url = remote ? git('remote', 'get-url', remote) : '';
  return {
    git: inside,
    mainBranch,
    remote,
    github: /(^|@|\/\/)([^/@]*@)?github\.com[:/]/i.test(url),
    gh: findExecutable('gh', dir, env) !== undefined,
  };
}

const record = (value: unknown): Json => (isObject(value) ? value : {});

function nodeFacts(dir: string, pkg: Json): StackFacts {
  const has = (file: string) => existsSync(join(dir, file));
  const declared = typeof pkg.packageManager === 'string' ? pkg.packageManager.split('@')[0] : '';
  const pm: 'npm' | 'pnpm' | 'yarn' | 'bun' = has('pnpm-lock.yaml') ? 'pnpm'
    : has('yarn.lock') ? 'yarn'
    : has('bun.lock') || has('bun.lockb') ? 'bun'
    : has('package-lock.json') ? 'npm'
    : declared === 'pnpm' || declared === 'yarn' || declared === 'bun' ? declared : 'npm';
  const scripts = record(pkg.scripts);
  const deps = { ...record(pkg.dependencies), ...record(pkg.devDependencies) };
  const script = (...names: string[]) => names.find((name) => typeof scripts[name] === 'string' && scripts[name] !== '');
  const runScript = (name: string) => [pm, 'run', name];
  const exec = (...args: string[]) => (pm === 'npm' ? ['npm', 'exec', '--', ...args]
    : pm === 'bun' ? ['bunx', ...args]
    : pm === 'yarn' ? ['yarn', ...args]
    : ['pnpm', 'exec', ...args]);

  const steps: GateStep[] = [];
  const typecheck = script('typecheck', 'type-check', 'check-types', 'tsc');
  if (typecheck) steps.push({ name: 'typecheck', run: runScript(typecheck) });
  else if ('typescript' in deps && has('tsconfig.json')) steps.push({ name: 'typecheck', run: exec('tsc', '--noEmit') });

  const lint = script('lint');
  if (lint) steps.push({ name: 'lint', run: runScript(lint) });
  else if ('eslint' in deps && ['js', 'mjs', 'cjs', 'ts'].some((ext) => has(`eslint.config.${ext}`))) {
    steps.push({ name: 'lint', run: exec('eslint', '.') });
  }

  if (script('build')) steps.push({ name: 'build', run: runScript('build') });

  const verify: StackFacts['verify'] = {};
  let testRunner: StackFacts['testRunner'];
  const test = script('test');
  const body = test ? String(scripts[test]) : '';
  if (test && !/no test specified/i.test(body)) {
    testRunner = /\bvitest\b/.test(body) ? 'vitest' : /\bjest\b/.test(body) ? 'jest' : 'other';
    // The reporter appends its own arguments, which only works when the script is one Vitest command.
    const single = /^vitest(\s+run)?(\s+-[^&|;<>]*)?$/.exec(body.trim());
    if (single) {
      const extra = single[1] || /\s--run\b/.test(body) ? [] : ['--run'];
      const forward = pm === 'npm' ? ['--', ...extra] : extra;
      steps.push({ name: 'test', run: [...runScript(test), ...forward], report: 'vitest-json', rerunTimeouts: true });
    } else {
      steps.push({ name: 'test', run: runScript(test), report: 'plain' });
    }
  } else if ('vitest' in deps) {
    testRunner = 'vitest';
    steps.push({ name: 'test', run: exec('vitest', 'run'), report: 'vitest-json', rerunTimeouts: true });
  }
  if (testRunner === 'vitest') verify.vitest = { run: exec('vitest', 'run') };
  else if (testRunner) verify.test = { run: pm === 'npm' ? [...runScript(test!), '--'] : runScript(test!) };
  if ('@playwright/test' in deps) verify.playwright = { run: exec('playwright', 'test') };

  return {
    packageManager: pm,
    install: [pm, 'install'],
    steps,
    verify,
    testRunner,
    changedTests: testRunner === 'vitest' ? exec('vitest', 'related', '--run', '--passWithNoTests', '{changed}') : undefined,
    versionSource: typeof pkg.version === 'string' ? 'package.json' : undefined,
  };
}

/** The body of one TOML table, up to the next table header. Enough for the few keys read here. */
export function tomlTable(toml: string, name: string): string | undefined {
  const lines = toml.split(/\r?\n/);
  const start = lines.findIndex((line) => line.replace(/#.*/, '').trim() === `[${name}]`);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^\s*\[\[?[^\]=]+\]\]?\s*(#.*)?$/.test(line));
  return rest.slice(0, end < 0 ? rest.length : end).join('\n');
}

const tomlString = (table: string | undefined, key: string) =>
  new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']*)["']`, 'm').exec(table ?? '')?.[1];

function pythonFacts(dir: string, env: NodeJS.ProcessEnv, warnings: string[]): StackFacts {
  const has = (file: string) => existsSync(join(dir, file));
  const toml = readText(join(dir, 'pyproject.toml')) ?? '';
  const requirements = readdirSync(dir)
    .filter((file) => /^requirements.*\.(txt|in)$/.test(file))
    .map((file) => readText(join(dir, file)) ?? '')
    .join('\n');
  const declares = (name: string) =>
    new RegExp(`["']${name}(\\[[^\\]]*\\])?\\s*([<>=!~;@ ][^"']*)?["']|^\\s*${name}\\s*=`, 'm').test(toml)
    || new RegExp(`^${name}(?![\\w-])`, 'm').test(requirements);
  const configured = (name: string, ...files: string[]) =>
    new RegExp(`^\\s*\\[tool\\.${name}[\\].]`, 'm').test(toml) || files.some(has) || declares(name);

  const pm: 'uv' | 'poetry' | 'pip' = has('uv.lock') ? 'uv' : has('poetry.lock') || /^\s*\[tool\.poetry\]/m.test(toml) ? 'poetry' : 'pip';
  const python = findExecutable('python3', dir, env) || !findExecutable('python', dir, env) ? 'python3' : 'python';
  const tool = (...args: string[]) => (pm === 'pip' ? [python, '-m', ...args] : [pm, 'run', ...args]);
  if (pm === 'pip') warnings.push('No uv or Poetry lockfile: set "install" in factory.config.json if a new worktree needs dependencies installed.');

  const steps: GateStep[] = [];
  const verify: StackFacts['verify'] = {};
  // A config that names what to check must not be overridden by a path on the command line.
  const mypyScoped = /^\s*(files|packages|modules)\s*=/m.test(tomlTable(toml, 'tool.mypy') ?? readText(join(dir, 'mypy.ini')) ?? '');
  if (configured('mypy', 'mypy.ini', '.mypy.ini')) steps.push({ name: 'typecheck', run: tool('mypy', ...(mypyScoped ? [] : ['.'])) });
  else if (configured('pyright', 'pyrightconfig.json')) steps.push({ name: 'typecheck', run: tool('pyright') });
  if (configured('ruff', 'ruff.toml', '.ruff.toml')) steps.push({ name: 'lint', run: tool('ruff', 'check', '.') });

  const testFiles = ['tests', 'test', '.'].some((folder) => {
    try {
      return readdirSync(join(dir, folder)).some((file) => /^(test_.*|.*_test)\.py$|^conftest\.py$/.test(file));
    } catch {
      return false;
    }
  });
  let testRunner: StackFacts['testRunner'];
  if (configured('pytest', 'pytest.ini', 'conftest.py') || testFiles) {
    testRunner = 'pytest';
    steps.push({ name: 'test', run: tool('pytest'), report: 'junit', rerunTimeouts: true });
    verify.pytest = { run: tool('pytest') };
  }

  const version = tomlString(tomlTable(toml, 'project'), 'version') ?? tomlString(tomlTable(toml, 'tool.poetry'), 'version');
  return {
    packageManager: pm,
    install: pm === 'uv' ? ['uv', 'sync'] : pm === 'poetry' ? ['poetry', 'install'] : undefined,
    steps,
    verify,
    testRunner,
    versionSource: version ? 'pyproject.toml' : undefined,
  };
}

function rustFacts(dir: string): StackFacts {
  const toml = readText(join(dir, 'Cargo.toml')) ?? '';
  const workspace = tomlTable(toml, 'workspace') === undefined ? [] : ['--workspace'];
  return {
    packageManager: 'cargo',
    steps: [
      { name: 'typecheck', run: ['cargo', 'check', ...workspace, '--all-targets'] },
      { name: 'lint', run: ['cargo', 'clippy', ...workspace, '--all-targets'] },
      { name: 'test', run: ['cargo', 'test', ...workspace], report: 'plain' },
    ],
    verify: { test: { run: ['cargo', 'test'] } },
    testRunner: 'cargo',
    versionSource: tomlString(tomlTable(toml, 'package'), 'version') ? 'Cargo.toml' : undefined,
  };
}

function goFacts(): StackFacts {
  return {
    packageManager: 'go',
    steps: [
      { name: 'lint', run: ['go', 'vet', './...'] },
      { name: 'test', run: ['go', 'test', './...'], report: 'plain' },
    ],
    verify: { test: { run: ['go', 'test'] } },
    testRunner: 'go',
  };
}

/** The dev server port a person is likely to have open (reserved), and the one Playwright starts (probe). */
function portFacts(dir: string): Detected['ports'] {
  const read = (stem: string) => ['ts', 'js', 'mjs', 'cjs', 'mts']
    .map((ext) => readText(join(dir, `${stem}.${ext}`)))
    .find((text) => text !== undefined);
  const port = (text: string) => {
    const match = /\bport\s*:\s*(\d{2,5})\b/.exec(text) ?? /\blocalhost:(\d{2,5})\b/.exec(text);
    return match ? Number(match[1]) : undefined;
  };
  const vite = read('vite.config');
  const next = read('next.config');
  const playwright = read('playwright.config');
  const dev = vite !== undefined ? port(vite) ?? 5173 : next !== undefined ? 3000 : undefined;
  const probe = playwright === undefined ? undefined : port(playwright);
  return {
    reserved: dev === undefined ? [] : [dev],
    probe: probe === undefined || probe === dev ? {} : { playwright: probe },
  };
}
