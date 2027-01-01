/** A run that waits for a usage limit is handed to another agent, by the command and by the board. */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import { uiState } from '../src/state/state.ts';
import { startUi } from '../src/ui/server.ts';
import { row } from '../src/ui/views.ts';
import { CLI, tempRepo, type Repo } from './helpers/repo.ts';

const repos: Repo[] = [];
afterAll(() => { for (const repo of repos.splice(0)) repo.done(); });

/** A ticket half done by the stub agent, whose run now waits an hour for its limit. */
async function waiting(args: string[], binary = 'claude') {
  const r = tempRepo({ remote: false, files: { '.gitignore': '.cache/\n.claude/\n.factory/\n' }, config: { version: undefined, paths: { log: undefined, logArchive: undefined } } });
  repos.push(r);
  const id = r.ticket(1);
  r.plan({ [id]: [{ write: { 'half.txt': 'h' }, limit: { resetsInSeconds: 3600 } }] });
  const script = join(r.root, binary);
  writeFileSync(script, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dirname, '../demo/board/agent.mjs')}' ${binary} "$@"\n`);
  chmodSync(script, 0o755);
  Object.assign(r.env, { CLAUDE_BIN: script });
  const child = spawn(process.execPath, [CLI, 'run', id, '--wait', ...args], { cwd: r.dir, env: r.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { out += chunk.toString(); });
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  const card = () => uiState(r.context()).tickets[0]!;
  for (let i = 0; i < 600 && !card().can.includes('handover'); i++) await sleep(50);
  return { r, id, card, ended, out: () => out };
}

describe.concurrent('handing over a run that waits for a limit', () => {
  it('goes on with the other agent and the work so far, in its worktree', { timeout: 90_000 }, async () => {
    const { r, id, card, ended, out } = await waiting(['--parallel', '1']);
    expect(card(), out()).toMatchObject({ can: ['handover'], live: expect.stringContaining('waiting for the stub limit') as string });
    const state = uiState(r.context());
    expect(row(state, state.tickets[0]!)).toMatchObject({ heldUntil: expect.any(Number) as number });

    const same = await r.cli(['handoff', id, 'stub']);
    expect([same.status, same.out]).toEqual([1, expect.stringContaining('already with stub')]);
    const missing = await r.cli(['handoff', id, 'codex']);
    expect([missing.status, missing.out]).toEqual([1, expect.stringContaining('codex is not installed')]);

    const handed = await r.cli(['handoff', id, 'claude/opus']);
    expect(handed.status, handed.out).toBe(0);
    expect(await ended, out()).toBe(0);
    expect(out()).toContain(`Handed ${id} from stub to claude: stub/${id} is now claude/${id}.`);
    expect(r.git('show', 'main:half.txt')).toBe('h');
    const { agentUsage, notes } = JSON.parse(r.git('show', `main:docs/tickets/${id}-sample.json`)) as { agentUsage: { provider: string }[]; notes: { text: string }[] };
    expect(agentUsage.map(({ provider }) => provider)).toEqual(['stub', 'claude']);
    expect(notes.map(({ text }) => text).join()).toContain('Handed off from stub to claude');
    expect(r.git('branch', '--list', `*/${id}`)).toBe('');
  });

  it('works from the board, in a worktree batch too, and is refused when nothing waits', { timeout: 90_000 }, async () => {
    const { r, id, ended, out } = await waiting(['--worktree']);
    const ui = await startUi(r.context(), { port: 0 });
    const origin = `http://127.0.0.1:${ui.port}`;
    const ask = async (body: object) => {
      const answer = await fetch(`${origin}/api/action`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-factory-key': ui.key! }, body: JSON.stringify(body) });
      return [answer.status, JSON.stringify(await answer.json())];
    };
    try {
      expect(await ask({ action: 'handover', id, agent: 'claude' })).toEqual([200, expect.stringContaining(`Handing ${id} to Claude Code`)]);
      expect(await ended, out()).toBe(0);
      expect(r.git('show', 'main:half.txt')).toBe('h');
      expect(r.git('branch', '--list', `*/${id}`)).toBe('');
      expect(existsSync(join(r.dir, `.git/factory/locks/ticket-${id}.handover`))).toBe(false);
      const two = r.ticket(2);
      expect(await ask({ action: 'handover', id: two, agent: 'claude' })).toEqual([409, expect.stringContaining('is not being run')]);
    } finally {
      await ui.close();
    }
  });
});
