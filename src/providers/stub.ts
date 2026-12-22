/**
 * A stand-in agent for tests, registered only when FACTORY_STUB names a script. The script runs with Node in the
 * checkout, finds the prompt in the file named by FACTORY_STUB_PROMPT, and prints its result as a JSON line,
 * `{"status":"ready","handoff":"…"}`. FACTORY_STUB_TIMEOUT_MS shortens the run's time cap.
 */
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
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
    resumes: true,
    async run({ cwd, prompt, tracePath, timeoutMs, idleMs, env: given = env, onHeartbeat, resume, keepSession }) {
      const promptFile = tracePath ? tracePath.replace(/\.jsonl$/, '.prompt.txt') : join(tmpdir(), `factory-stub-${process.pid}.txt`);
      writeFileSync(promptFile, prompt);
      let result: AgentResult | undefined;
      let data: unknown;
      const { launched, failure } = await runJsonLines('node', [resolve(script)], cwd, (event) => {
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
      return { launched, failure, result, data, sessionId, tokens: null, commands: result ? 1 : 0 };
    },
  };
}
