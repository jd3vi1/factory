/** What a drafting agent returns: its JSON Schema, and the reading of its answer. */
import { existsSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { z } from 'zod';
import type { Context } from '../context.ts';
import { vocabulary } from '../tickets/schema.ts';

/** Every property required and no extras: the strictest agent CLI accepts nothing looser. */
export function draftSchema(ctx: Context) {
  const { types, priorities } = vocabulary(ctx.config);
  const string = { type: 'string' };
  const strings = { type: 'array', items: string };
  const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  return object({
    title: string,
    type: { type: 'string', enum: types },
    priority: { type: 'string', enum: priorities },
    epic: string,
    what: string,
    criteria: strings,
    startHere: strings,
    verify: strings,
    dependsOn: strings,
    ...ctx.config.plainWords && { plain: object({ title: string, about: string }) },
    recommended: object({ agent: { type: 'string', enum: Object.keys(ctx.providers) }, model: string, effort: string, why: string }),
  });
}

const list = z.array(z.string()).default([]).transform((entries) => entries.map((entry) => entry.trim()).filter(Boolean));

const answer = z.object({
  title: z.string().trim().min(1),
  type: z.string().optional(),
  priority: z.string().optional(),
  epic: z.string().trim().optional(),
  what: z.string().trim().min(1),
  criteria: list,
  startHere: list,
  verify: list,
  dependsOn: list,
  plain: z.object({ title: z.string().trim().min(1), about: z.string().trim().min(1) }).optional().catch(undefined),
  recommended: z.object({ agent: z.string(), model: z.string(), effort: z.string().optional(), why: z.string() }).optional(),
});
export type Draft = z.infer<typeof answer>;

export function parseDraft(value: unknown): Draft {
  if (value === undefined) throw new Error('The agent returned no ticket.');
  const parsed = answer.safeParse(value);
  if (!parsed.success) throw new Error(`The agent's ticket is not usable: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'answer'}: ${i.message}`).join('; ')}`);
  return parsed.data;
}

const EXTENSIONS = /\.(?:c|cc|cjs|cpp|cs|css|go|h|html|java|js|json|jsx|kt|md|mjs|php|py|rb|rs|scss|sh|sql|svelte|swift|toml|ts|tsx|txt|vue|xml|yaml|yml)$/i;

/** The path a startHere entry names, or undefined when it names a symbol or a sentence. */
function pathIn(entry: string): string | undefined {
  const first = entry.split(/\s/)[0]!.replace(/^`|[`,;]+$/g, '').replace(/(?:#|:).*$/, '');
  return first.includes('/') || EXTENSIONS.test(first) ? first : undefined;
}

/** Split off the entries naming files that are not there. */
export function existingPaths(ctx: Context, entries: string[]): { kept: string[]; dropped: string[] } {
  const exists = (path: string) => !isAbsolute(path) && !normalize(path).startsWith('..') && existsSync(join(ctx.root, path));
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const entry of entries) {
    const path = pathIn(entry);
    (path === undefined || exists(path) ? kept : dropped).push(entry);
  }
  return { kept, dropped };
}
