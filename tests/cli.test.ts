/** Help, completion, restarting on new code. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { completionScript, SHELLS } from '../src/cli/completion.ts';
import { renderHelp } from '../src/cli/help.ts';
import { factoryCli, runCli } from '../src/cli/specs.ts';
import { RELOAD_ENV, restartIfChanged, runnerFingerprint } from '../src/runner/reload.ts';
import { tempRepo } from './helpers/repo.ts';

const repo = tempRepo({ remote: false, config: { commands: { run: 'make run' } } });
const ctx = repo.context();
const clis = [factoryCli(ctx), runCli(ctx)];
afterAll(() => repo.done());

const available = (shell: string) => {
  try {
    execFileSync(shell, ['-c', 'exit 0']);
    return true;
  } catch {
    return false;
  }
};

describe('help and completion', () => {
  it('lists every command and has help for each', () => {
    const [cli] = clis;
    const all = renderHelp(cli!);
    for (const command of cli!.commands) {
      expect(all).toContain(command.name);
      expect(renderHelp(cli!, command.name)).toContain('Usage');
    }
    expect(all).not.toContain('\x1b[');
  });

  it.each(SHELLS)('writes a %s script naming every command and option', (shell) => {
    for (const cli of clis) {
      const script = completionScript(cli, shell);
      for (const word of [...cli.commands.map((c) => c.name), ...(cli.options ?? []).map((o) => o.name)]) expect(script).toContain(word);
      if (shell !== 'fish' && available(shell)) execFileSync(shell, ['-n'], { input: script });
    }
  });

  it('completes ticket ids in bash', () => {
    if (!available('bash')) return;
    repo.ticket(7);
    const probe = `${completionScript(clis[0]!, 'bash')}\nCOMP_WORDS=(factory show ""); COMP_CWORD=2; _factory_factory 0; echo "\${COMPREPLY[@]}"`;
    expect(execFileSync('bash', ['-c', probe], { cwd: repo.dir, encoding: 'utf8' })).toContain('T-007');
  });

  it('works outside a project', async () => {
    const help = await repo.cli(['--help'], {}, repo.root);
    expect(help.status, help.out).toBe(0);
    expect((await repo.cli(['completion', 'zsh'], {}, repo.root)).stdout).toContain('compdef');
    expect((await repo.cli(['list'], {}, repo.root)).status).toBe(1);
  });
});

describe('restart on new code', () => {
  it('fingerprints the package and config, and restarts once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-reload-'));
    try {
      const config = join(dir, 'factory.config.json');
      writeFileSync(config, '{}');
      writeFileSync(join(dir, 'a.ts'), '1');
      const before = runnerFingerprint(dir, config);
      expect(runnerFingerprint(dir, config)).toBe(before);
      writeFileSync(join(dir, 'a.ts'), '2');
      expect(runnerFingerprint(dir, config)).not.toBe(before);
      expect(RELOAD_ENV).toBe('FACTORY_RELOADED');
      expect(restartIfChanged(before, before, () => {})).toBe(false);
      expect(restartIfChanged(before, 'other', () => {}, (env) => (env[RELOAD_ENV] === 'other' ? 3 : 1))).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
