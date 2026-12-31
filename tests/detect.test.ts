import { describe, expect, it } from 'vitest';
import { detect, tomlTable } from '../src/init/detect.ts';
import { cargoProject, commit, envWith, git, goProject, project, pytestProject, tempDir, viteApp } from './init-fixtures.ts';

const env = () => ({ ...process.env, PATH: `${envWith().PATH}:${process.env.PATH}` });
const runs = (detected: ReturnType<typeof detect>) => Object.fromEntries(detected.gate.map((step) => [step.name, step.run.join(' ')]));

describe('detect', () => {
  it('gives an empty repository a gate that can run, and says it checks almost nothing', () => {
    const found = detect(project());
    expect(found.gate).toEqual([{ name: 'whitespace', run: ['git', 'diff', '--check'] }]);
    expect(found).toMatchObject({ git: true, stacks: [], mainBranch: 'main', versionSource: 'none', github: false, quickCheck: [] });
    expect(found.warnings.join()).toContain('whitespace');
  });

  it('reads a Vite and TypeScript app', () => {
    const found = detect(project(viteApp));
    expect(runs(found)).toEqual({
      typecheck: 'pnpm exec tsc --noEmit', lint: 'pnpm run lint', build: 'pnpm run build', test: 'pnpm run test --run',
    });
    expect(found.gate.at(-1)).toMatchObject({ report: 'vitest-json', rerunTimeouts: true });
    expect(found.quickCheck.map((step) => step.name)).toEqual(['typecheck', 'lint', 'changed-tests']);
    expect(found.quickCheck.at(-1)).toEqual({ name: 'changed-tests', run: ['pnpm', 'exec', 'vitest', 'related', '--run', '--passWithNoTests', '{changed}'], maxSeconds: 60 });
    expect(found).toMatchObject({
      packageManager: 'pnpm', install: ['pnpm', 'install'], testRunner: 'vitest', report: 'vitest-json', versionSource: 'package.json',
      ports: { reserved: [5300], probe: { playwright: 4300 } },
    });
    expect(found.verify).toEqual({ vitest: { run: ['pnpm', 'exec', 'vitest', 'run'] }, playwright: { run: ['pnpm', 'exec', 'playwright', 'test'] } });
  });

  it('forwards reporter arguments through npm, and leaves a compound test script alone', () => {
    const single = detect(project({ 'package.json': { scripts: { test: 'vitest run' } }, 'package-lock.json': '{}' }));
    expect(single.gate[0]).toMatchObject({ run: ['npm', 'run', 'test', '--'], report: 'vitest-json' });
    const compound = detect(project({ 'package.json': { scripts: { test: 'vitest run && node check.js' } } }));
    expect(compound.gate[0]).toMatchObject({ run: ['npm', 'run', 'test'], report: 'plain' });
  });

  it('ignores the placeholder npm test script', () => {
    const found = detect(project({ 'package.json': { scripts: { test: 'echo "Error: no test specified" && exit 1' } } }));
    expect(found.gate.map((step) => step.name)).toEqual(['whitespace']);
    expect(found.testRunner).toBeUndefined();
  });

  it.each([['yarn.lock', 'yarn'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']])('takes the package manager from %s', (lock, pm) => {
    expect(detect(project({ 'package.json': {}, [lock]: '' })).packageManager).toBe(pm);
  });

  it('reads a pytest project that uses uv', () => {
    const found = detect(project(pytestProject));
    expect(runs(found)).toEqual({ typecheck: 'uv run mypy .', lint: 'uv run ruff check .', test: 'uv run pytest' });
    expect(found).toMatchObject({ stacks: ['python'], packageManager: 'uv', install: ['uv', 'sync'], testRunner: 'pytest', report: 'junit', versionSource: 'pyproject.toml' });
  });

  it('uses the Python interpreter when there is no uv or Poetry, and leaves installing to the person', () => {
    const found = detect(project({ 'requirements-dev.txt': 'pytest==8.0\npytest-cov\n', 'requirements.txt': 'ruff-lsp\n' }), { env: env() });
    expect(found.gate).toEqual([expect.objectContaining({ run: ['python3', '-m', 'pytest'] })]);
    expect(found.install).toBeUndefined();
    expect(found.warnings.join()).toContain('"install"');
    expect(detect(project({ 'poetry.lock': '', 'pyproject.toml': '[tool.poetry]\nversion = "2.0.0"\n' })).packageManager).toBe('poetry');
  });

  it('leaves mypy its own file list when the config has one', () => {
    const found = detect(project({ 'uv.lock': '', 'pyproject.toml': '[tool.mypy]\nfiles = ["src"]\n' }));
    expect(found.gate[0]?.run).toEqual(['uv', 'run', 'mypy']);
  });

  it('reads Cargo and Go projects', () => {
    const rust = detect(project(cargoProject));
    expect(runs(rust)).toEqual({ typecheck: 'cargo check --all-targets', lint: 'cargo clippy --all-targets', test: 'cargo test' });
    expect(rust).toMatchObject({ packageManager: 'cargo', versionSource: 'Cargo.toml', report: 'plain' });
    const go = detect(project(goProject));
    expect(runs(go)).toEqual({ lint: 'go vet ./...', test: 'go test ./...' });
    expect(go).toMatchObject({ packageManager: 'go', versionSource: 'none' });
  });

  it('runs both gates in a repository with two stacks, without clashing names', () => {
    const found = detect(project({ ...viteApp, ...goProject }));
    expect(found.gate.map((step) => step.name)).toEqual(['typecheck', 'lint', 'build', 'test', 'lint-go', 'test-go']);
    expect(found.quickCheck.map((step) => step.name)).toEqual(['typecheck', 'lint', 'lint-go', 'changed-tests']);
    expect(found.warnings.join()).toContain('node and go');
  });

  it('finds the main branch, the remote and GitHub', () => {
    const root = project({ VERSION: '1.0.0\n' });
    commit(root);
    git(root, 'remote', 'add', 'origin', 'git@github.com:example/demo.git');
    git(root, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    git(root, 'switch', '-qc', 'side');
    const found = detect(root, { env: envWith('gh', 'claude') });
    expect(found).toMatchObject({ mainBranch: 'trunk', remote: 'origin', github: true, versionSource: 'VERSION' });
  });

  it('warns when the current branch stands in for the main branch', () => {
    const root = project();
    git(root, 'switch', '-qc', 'side');
    expect(detect(root).warnings.join()).toContain('"side"');
    git(root, 'remote', 'add', 'origin', 'https://example.com/github.com/demo.git');
    expect(detect(root).github).toBe(false);
  });

  it('finds OpenCode, and says what its free models do when it is the only agent', () => {
    const alone = detect(project(), { env: envWith('opencode') });
    expect(alone.agents).toEqual(['opencode']);
    expect(alone.warnings.join()).toContain('send your code');
    const beside = detect(project(), { env: envWith('opencode', 'claude') });
    expect(beside.agents).toEqual(['claude', 'opencode']);
    expect(beside.warnings.join()).not.toContain('OpenCode');
  });

  it('reports a folder outside Git', () => {
    expect(detect(tempDir())).toMatchObject({ git: false, mainBranch: 'main' });
  });

  it('reads one TOML table', () => {
    expect(tomlTable('[a]\nx = 1\n[[b]]\ny = 2\n', 'a')).toBe('x = 1');
    expect(tomlTable('[a]\n', 'c')).toBeUndefined();
  });
});
