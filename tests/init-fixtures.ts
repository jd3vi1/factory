/** Throwaway projects for the init and doctor tests. Nothing here installs or downloads anything. */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, lstatSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach } from 'vitest';

const made: string[] = [];
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

export function tempDir(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'factory-init-')));
  made.push(folder);
  return folder;
}

export function write(root: string, files: Record<string, string | object>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof contents === 'string' ? contents : `${JSON.stringify(contents, null, 2)}\n`);
  }
}

export const git = (root: string, ...args: string[]) => execFileSync('git', args, {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid',
  },
});

export function commit(root: string, message = 'change'): void {
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', message);
}

/** A Git repository named `name`, with `files` in it. */
export function project(files: Record<string, string | object> = {}, name = 'demo-app'): string {
  const root = join(tempDir(), name);
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  write(root, files);
  return root;
}

/** An environment whose PATH holds only the named fake tools (plus Git's folder), so hosts don't differ. */
export function envWith(...tools: string[]): NodeJS.ProcessEnv {
  const bin = tempDir();
  for (const tool of tools) {
    writeFileSync(join(bin, tool), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, tool), 0o755);
  }
  return { PATH: [bin].join(delimiter) };
}

/** Every file and link under `root`, leaving Git's folder out, to show what a run changed. */
export function snapshot(root: string, under = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of readdirSync(join(root, under)).sort()) {
    if (name === '.git') continue;
    const path = under ? `${under}/${name}` : name;
    const stats = lstatSync(join(root, path));
    if (stats.isSymbolicLink()) result[path] = `-> ${readlinkSync(join(root, path))}`;
    else if (stats.isDirectory()) Object.assign(result, snapshot(root, path));
    else result[path] = readFileSync(join(root, path), 'utf8');
  }
  return result;
}

export const readJson = (root: string, path: string) => JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const viteApp = {
  'package.json': {
    name: 'demo-app', version: '0.3.0', private: true,
    scripts: { dev: 'vite', build: 'tsc && vite build', lint: 'eslint .', test: 'vitest' },
    devDependencies: { vite: '^6.0.0', vitest: '^3.0.0', typescript: '^5.0.0', '@playwright/test': '^1.0.0' },
  },
  'pnpm-lock.yaml': '',
  'tsconfig.json': '{}',
  'vite.config.ts': "export default { server: { port: 5300 } };\n",
  'playwright.config.ts': "export default { webServer: { url: 'http://localhost:4300' } };\n",
};

export const pytestProject = {
  'pyproject.toml': '[project]\nname = "demo"\nversion = "1.2.0"\ndependencies = []\n\n[dependency-groups]\ndev = ["pytest>=8", "ruff", "mypy"]\n\n[tool.ruff]\nline-length = 100\n',
  'uv.lock': '',
  'tests/test_demo.py': 'def test_demo():\n    assert True\n',
};

export const cargoProject = {
  'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\n\n[dependencies]\n',
  'src/lib.rs': '',
};

export const goProject = { 'go.mod': 'module example.com/demo\n\ngo 1.24\n', 'demo.go': 'package demo\n' };
