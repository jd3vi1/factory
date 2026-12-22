/**
 * A stand-in agent for tests, registered only when FACTORY_STUB names a script. The script runs with Node in the
 * checkout, finds the prompt in the file named by FACTORY_STUB_PROMPT, and prints its result as a JSON line,
 * `{"status":"ready","handoff":"…"}`. It may first print `{"type":"usage","input":1,"cachedInput":0,"output":1}`, the
 * tokens spent so far. FACTORY_STUB_TIMEOUT_MS shortens the run's time cap.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runJsonLines } from './process.ts';
import type { Tokens } from '../usage/usage.ts';
import { parseResult, traceEvents, type AgentResult, type Provider } from './types.ts';

/** Keeps the last tokens a stream reported. */
function collect() {
  let tokens: Tokens | null = null;
  return {
    observe(event: Record<string, unknown>) {
      const { type, input, cachedInput, output } = event;
      if (type === 'usage') tokens = { input: Number(input), cachedInput: Number(cachedInput), output: Number(output) };
    },
    tokens: () => tokens,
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
    fromTrace(trace) {
      const stream = collect();
      for (const event of traceEvents(trace)) stream.observe(event);
      return { tokens: stream.tokens(), commands: 0 };
    },
    async run({ cwd, prompt, tracePath, timeoutMs, idleMs, env: given = env, onHeartbeat }) {
      const promptFile = tracePath ? tracePath.replace(/\.jsonl$/, '.prompt.txt') : join(tmpdir(), `factory-stub-${process.pid}.txt`);
      writeFileSync(promptFile, prompt);
      let result: AgentResult | undefined;
      const stream = collect();
      const { launched, failure, sleptSeconds } = await runJsonLines('node', [resolve(script)], cwd, (event) => {
        stream.observe(event);
        result = parseResult(event) ?? result;
      }, {
        trace: tracePath, onHeartbeat,
        maxMs: env.FACTORY_STUB_TIMEOUT_MS ? Number(env.FACTORY_STUB_TIMEOUT_MS) : timeoutMs,
        idleMs: env.FACTORY_STUB_IDLE_MS ? Number(env.FACTORY_STUB_IDLE_MS) : idleMs,
        env: { ...given, FACTORY_STUB_PROMPT: promptFile },
      });
      return { launched, failure, sleptSeconds, result, tokens: stream.tokens(), commands: 0 };
    },
  };
}
