/**
 * A stand-in agent for tests, registered only when FACTORY_STUB names a script. The script runs with Node in the
 * checkout, finds the prompt in the file named by FACTORY_STUB_PROMPT, and prints its result as a JSON line,
 * `{"status":"ready","handoff":"…"}`. FACTORY_STUB_TIMEOUT_MS shortens the run's time cap.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runJsonLines } from './process.ts';
import { parseResult, type AgentResult, type Provider } from './types.ts';

export function stubProvider(script: string, env: NodeJS.ProcessEnv): Provider {
  return {
    id: 'stub',
    name: 'Stub agent',
    models: { echo: { id: 'stub-echo' } },
    defaultModel: 'echo',
    defaultEffort: 'medium',
    efforts: ['low', 'medium', 'high'],
    async run({ cwd, prompt, tracePath, timeoutMs }) {
      const promptFile = tracePath ? tracePath.replace(/\.jsonl$/, '.prompt.txt') : join(tmpdir(), `factory-stub-${process.pid}.txt`);
      writeFileSync(promptFile, prompt);
      let result: AgentResult | undefined;
      const previous = process.env.FACTORY_STUB_PROMPT;
      process.env.FACTORY_STUB_PROMPT = promptFile;
      try {
        const limit = env.FACTORY_STUB_TIMEOUT_MS ? Number(env.FACTORY_STUB_TIMEOUT_MS) : timeoutMs;
        const { launched, failure } = await runJsonLines('node', [resolve(script)], cwd, (event) => {
          result = parseResult(event) ?? result;
        }, tracePath, limit);
        return { launched, failure, result, tokens: null, commands: 0 };
      } finally {
        if (previous === undefined) delete process.env.FACTORY_STUB_PROMPT;
        else process.env.FACTORY_STUB_PROMPT = previous;
      }
    },
  };
}
