/** Everything a command needs, made once by the CLI and passed down. */
import { loadConfig, findRoot } from './config/load.ts';
import type { Config } from './config/schema.ts';
import { CONFIG_FILE } from './config/defaults.ts';
import { gitIn, gitRawIn, type Git } from './git/git.ts';
import { createProviders } from './providers/index.ts';
import type { Provider } from './providers/types.ts';
import { humanTimes } from './times.ts';

export type Context = {
  root: string;
  config: Config;
  git: Git;
  gitRaw: Git;
  /** What messages tell people to type. */
  commands: Config['commands'];
  log: (line: string) => void;
  providers: Record<string, Provider>;
  env: NodeJS.ProcessEnv;
};

export function createContext(root: string, config: Config, env: NodeJS.ProcessEnv = process.env): Context {
  return { root, config, git: gitIn(root), gitRaw: gitRawIn(root), commands: config.commands, log: (line) => console.log(humanTimes(line, env)), providers: createProviders(env, config.agents.models, config.agents.through), env };
}

export function openProject(cwd: string, env: NodeJS.ProcessEnv = process.env): Context {
  const root = findRoot(cwd);
  if (!root) throw new Error(`No ${CONFIG_FILE} in ${cwd} or any folder above it. Run from inside your project, or add one at its root: { "project": { "ticketPrefix": "T" } }`);
  return createContext(root, loadConfig(root), env);
}
