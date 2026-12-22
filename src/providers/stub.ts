/**
 * A stand-in agent for tests, registered only when FACTORY_STUB names a script. The script runs with Node in the
 * checkout, finds the prompt in the file named by FACTORY_STUB_PROMPT, and prints its result as a JSON line,
 * `{"status":"ready","handoff":"…"}`. It may first print `{"type":"usage","input":1,"cachedInput":0,"output":1}`, the
 * tokens spent so far, or `{"type":"limit","resetsInSeconds":5,"message":"…"}`, a run stopped by a usage limit.
 * FACTORY_STUB_LIMITS names a JSON file holding the account's usage windows. FACTORY_STUB_TIMEOUT_MS shortens the run's time cap.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { runJsonLines } from './process.ts';
import type { LimitSnapshot, Tokens } from '../usage/usage.ts';
import { parseResult, traceEvents, type AgentResult, type Provider, type RunOutput } from './types.ts';

/** Keeps the last tokens a stream reported. */
function collect() {
  let tokens: Tokens | null = null;
  let limit: RunOutput['limit'];
  return {
    observe(event: Record<string, unknown>) {
      const { type, input, cachedInput, output } = event;
      if (type === 'limit') {
        const { resetsInSeconds: seconds, message } = event;
        limit = { resetsAt: typeof seconds === 'number' ? Math.ceil(Date.now() / 1000) + seconds : null, message: String(message ?? 'usage limit reached') };
      }
      if (type === 'usage') tokens = { input: Number(input), cachedInput: Number(cachedInput), output: Number(output) };
    },
    tokens: () => tokens,
    limit: () => limit,
  };
}

export function stubProvider(script: string, env: NodeJS.ProcessEnv): Provider {
  return {
    id: 'stub',
    name: 'Stub agent',
    models: { echo: { id: 'stub-echo', rates: { unit: 'usd', basis: 'stub rates', input: 1, cachedInput: 0, output: 1 } } },
    defaultModel: 'echo',
    defaultEffort: 'medium',
    efforts: ['low', 'medium', 'high'],
    resumes: true,
    async readLimits() {
      const file = env.FACTORY_STUB_LIMITS;
      return file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as LimitSnapshot : undefined;
    },
    fromTrace(trace) {
      const stream = collect();
      for (const event of traceEvents(trace)) stream.observe(event);
      return { tokens: stream.tokens(), commands: 0 };
    },
    async run({ cwd, prompt, tracePath, timeoutMs, idleMs, env: given = env, onHeartbeat, resume, keepSession }) {
      const promptFile = tracePath ? tracePath.replace(/\.jsonl$/, '.prompt.txt') : join(tmpdir(), `factory-stub-${process.pid}.txt`);
      writeFileSync(promptFile, prompt);
      let result: AgentResult | undefined;
      let data: unknown;
      const stream = collect();
      const { launched, failure, sleptSeconds } = await runJsonLines('node', [resolve(script)], cwd, (event) => {
        stream.observe(event);
        data = event;
        result = parseResult(event) ?? result;
      }, {
        trace: tracePath, onHeartbeat,
        maxMs: env.FACTORY_STUB_TIMEOUT_MS ? Number(env.FACTORY_STUB_TIMEOUT_MS) : timeoutMs,
        idleMs: env.FACTORY_STUB_IDLE_MS ? Number(env.FACTORY_STUB_IDLE_MS) : idleMs,
        env: { ...given, FACTORY_STUB_PROMPT: promptFile, FACTORY_STUB_RESUME: resume ?? '' },
      });
      // A session id survives a resume, like the real CLIs'.
      const sessionId = resume ?? (keepSession ? `stub-${basename(promptFile, '.prompt.txt')}` : undefined);
      const limit = stream.limit();
      return { launched, failure: limit?.message ?? failure, ...(limit ? { limit } : {}), sleptSeconds, result, data, sessionId, tokens: stream.tokens(), commands: result ? 1 : 0 };
    },
  };
}
