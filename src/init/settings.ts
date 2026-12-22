/**
 * The few settings init and upgrade need to render templates, read straight from factory.config.json
 * so that a config with an unrelated mistake can still be upgraded.
 */
import { join } from 'node:path';
import { isObject, readText } from './system.ts';

export type Settings = {
  ticketPrefix: string;
  tickets: string;
  guide: string;
  commands: { tickets: string; run: string; verify: string };
};

export const DEFAULT_COMMANDS: Settings['commands'] = { tickets: 'factory', run: 'factory run', verify: 'factory verify' };
export const CONFIG_FILE = 'factory.config.json';

export function settingsFrom(config: unknown): Settings {
  const section = (name: string) => {
    const value = isObject(config) ? config[name] : undefined;
    return isObject(value) ? value : {};
  };
  const string = (value: unknown, fallback: string) => (typeof value === 'string' && value ? value : fallback);
  const commands = section('commands');
  return {
    ticketPrefix: string(section('project').ticketPrefix, 'T'),
    tickets: string(section('paths').tickets, 'docs/tickets'),
    guide: string(section('paths').guide, 'AGENTS.md'),
    commands: {
      tickets: string(commands.tickets, DEFAULT_COMMANDS.tickets),
      run: string(commands.run, DEFAULT_COMMANDS.run),
      verify: string(commands.verify, DEFAULT_COMMANDS.verify),
    },
  };
}

/** Settings from `root`'s config. Throws when the file is missing or not JSON. */
export function readSettings(root: string): Settings {
  const text = readText(join(root, CONFIG_FILE));
  if (text === undefined) throw new Error(`No ${CONFIG_FILE} in this folder. Run \`factory init\` first.`);
  try {
    return settingsFrom(JSON.parse(text));
  } catch (error) {
    throw new Error(`${CONFIG_FILE} is not valid JSON. Fix it, then run this again.`, { cause: error });
  }
}
