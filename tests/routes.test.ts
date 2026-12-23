/** A run through OpenCode: what its record and status say, and how its saved events are read later. */
import { realpathSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import type { LiveQuestion, Provider, RunRequest } from '../src/providers/types.ts';
import { createProviders } from '../src/providers/index.ts';
import { readStatus, type RunStatus } from '../src/runner-status/status.ts';
import { fromTrace } from '../src/runner/record.ts';
import { runQueue } from '../src/runner/run.ts';
import { tempRepo } from './helpers/repo.ts';

const repo = tempRepo({ remote: false, files: { '.gitignore': '.cache/\n' }, config: { agents: { opencode: { live: true, port: 4801, questionMinutes: 2 } } } });
afterAll(() => repo.done());

const question: LiveQuestion = { id: 'q1', text: 'Which colour?', options: [], askedAt: '2026-01-05T10:00:00Z' };

describe('a run through OpenCode', { timeout: 60_000 }, () => {
  it('records its route and, live, shows its session and question until it ends', async () => {
    const id = repo.ticket(1);
    repo.plan({ [id]: [{ write: { 'a.txt': 'a\n' } }] });
    const ctx = repo.context();
    const { stub } = ctx.providers;
    const dir = `.cache/ticket-runs/${id}`;
    const seen: (RunStatus | undefined)[] = [];
    let asked: RunRequest | undefined;
    const routed: Provider = {
      ...stub!, route: 'opencode',
      async run(request) {
        asked = request;
        request.live!.onSession!('ses_1');
        request.live!.onQuestion!(question);
        request.onHeartbeat!({ lastOutputAt: Date.now() });
        seen.push(readStatus(`${repo.dir}/${dir}`));
        request.live!.onQuestion!(null);
        seen.push(readStatus(`${repo.dir}/${dir}`));
        return stub!.run(request);
      },
    };
    ctx.providers = { ...ctx.providers, stub: routed };
    await runQueue(ctx, { once: true, rerun: false, retries: 0, ticketId: id, choice: {} }, { restartOnNewCode: () => {}, inWorktree: false });

    expect(asked).toMatchObject({ opencode: { maxRetryWaitMs: 300_000 }, live: { port: 4801, ticket: id, questionMs: 120_000 } });
    expect(asked!.live!.gitDir).toMatch(/\.git$/);
    expect(realpathSync(asked!.live!.root)).toBe(realpathSync(repo.dir));
    expect(seen[0]).toMatchObject({ live: { session: 'ses_1' }, question });
    expect(seen[1]).not.toHaveProperty('question');
    expect(readStatus(`${repo.dir}/${dir}`)).toMatchObject({ phase: 'finished' });
    expect(readStatus(`${repo.dir}/${dir}`)).not.toHaveProperty('live');
    expect(repo.readTicket(id).agentUsage).toMatchObject([{ provider: 'stub', route: 'opencode', outcome: 'Check passed' }]);
  });

  it('reads a saved run by the route it ran on, whatever the setting says now', () => {
    const direct = `${JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 0 } })}\n`;
    const routed = `${JSON.stringify({ type: 'step_finish', sessionID: 'ses_1', part: { tokens: { input: 7, output: 2 } } })}\n`;
    repo.write('direct.jsonl', direct);
    repo.write('routed.jsonl', routed);
    const ctx = repo.context();
    for (const through of [{}, { codex: 'opencode' as const }]) {
      ctx.providers = createProviders(ctx.env, {}, through);
      expect(fromTrace(ctx, 'codex', { id: 'm' }, 'direct.jsonl').tokens).toMatchObject({ input: 10, output: 3 });
      expect(fromTrace(ctx, 'codex', { id: 'm' }, 'routed.jsonl', 'opencode').tokens).toMatchObject({ input: 7, output: 2 });
    }
  });
});
