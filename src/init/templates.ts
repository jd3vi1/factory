/** The files under templates/, with `{{name}}` filled in. The folder sits two levels up from both src/ and dist/. */
import { readFileSync } from 'node:fs';
import type { Settings } from './settings.ts';

const template = (name: string) => readFileSync(new URL(`../../templates/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

const values = (settings: Settings) => ({
  prefix: settings.ticketPrefix,
  folder: settings.tickets,
  guide: settings.guide,
  tickets: settings.commands.tickets,
  run: settings.commands.run,
  verify: settings.commands.verify,
});

export const guideBlock = (settings: Settings) => fill(template('agents-block.md'), values(settings));
export const ticketsReadme = (settings: Settings) => fill(template('tickets-readme.md'), values(settings));
export const releaseLog = (version: string) => fill(template('log.md'), { version });

export function exampleTicket(prefix: string, created: string, recommended: object, startHere: string[]): object {
  const ticket = JSON.parse(fill(template('example-ticket.json'), { prefix, created })) as Record<string, unknown>;
  return { ...ticket, startHere, recommended };
}

/**
 * The rules every run's prompt starts with, unless the project sets `prompt.rules`.
 * `{ticketId}` and `{guide}` are left for the runner to fill.
 */
export function defaultPromptRules(): string[] {
  return JSON.parse(template('prompt-rules.json')) as string[];
}
