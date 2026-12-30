/** `settings`: read and change factory.config.json the way the board's settings screen does. */
import type { Context } from '../context.ts';
import { Refused } from '../refused.ts';
import { saveSettings, settings } from '../settings/settings.ts';
import { painter, useColor } from '../style.ts';

export type SettingsValues = { json?: boolean; default?: boolean };
type Group = ReturnType<typeof settings>['groups'][number];
type Field = Group['fields'][number];

const ON = ['on', 'true', 'yes'], OFF = ['off', 'false', 'no'];

/** The words typed after the key as the value the field takes. Each word is a line of a list or of commands. */
function typed(ctx: Context, field: Field, words: string[]): unknown {
  const how = (what: string) => new Refused(`${field.key} takes ${what}. See it with: ${ctx.commands.tickets} settings ${field.key}`, 400);
  const text = words.join(' ').trim();
  if (field.type === 'list') {
    const items = words.flatMap((word) => word.split(',')).map((word) => word.trim()).filter(Boolean);
    // As on the board: emptied, it is the default again.
    return items.length ? items : null;
  }
  if (field.type === 'commands') return words.join('\n');
  if (field.type === 'switch') {
    if (!ON.includes(text) && !OFF.includes(text)) throw how('on or off');
    return ON.includes(text);
  }
  if (field.type === 'number') {
    if (!text || !Number.isFinite(Number(text))) throw how('a number');
    return Number(text);
  }
  return text;
}

const plain = ({ type, value }: Field) => (type === 'switch' ? (value ? 'on' : 'off') : Array.isArray(value) ? value.join(', ') : String(value ?? ''));

function one(ctx: Context, field: Field): string {
  const p = painter(useColor());
  const value = plain(field);
  const options = field.options?.map(([id]) => id).filter(Boolean);
  return [
    `${p.bold(field.key)}  ${field.label}`,
    value.includes('\n') ? value.split('\n').map((line) => `  ${line}`).join('\n') : `  ${value || p.dim('not set')}${field.unit && value ? ` ${field.unit}` : ''}`,
    ...field.isDefault ? [p.dim('  This is the default.')] : [],
    ...field.hint ? [p.dim(`  ${field.hint}`)] : [],
    ...options?.length ? [p.dim(`  One of: ${options.join(', ')}.`)] : [],
    `  Change it: ${p.command(`${ctx.commands.tickets} settings ${field.key} <value>`)}`,
  ].join('\n');
}

function table(groups: Group[]): string {
  const p = painter(useColor());
  const wide = Math.max(...groups.flatMap(({ fields }) => fields.map(({ key }) => key.length)));
  return groups.map(({ title, fields }) => [p.bold(title), ...fields.map((field) => {
    const value = plain(field).split('\n').join('; ');
    return `  ${field.key.padEnd(wide)}  ${field.isDefault ? p.dim(value || '-') : value || '-'}`;
  })].join('\n')).join('\n\n');
}

export function settingsCommand(ctx: Context, [key, ...words]: string[], values: SettingsValues): number {
  const now = settings(ctx);
  const p = painter(useColor());
  const changing = words.length > 0 || values.default === true;
  if (key === undefined) {
    if (changing) throw new Error(`Name the setting to put back: ${ctx.commands.tickets} settings <key> --default`);
    ctx.log(values.json ? JSON.stringify(now, null, 2) : `${table(now.groups)}\n\n${p.dim(`${ctx.commands.tickets} settings <key> says more about one. The rest is in ${now.file}: ${now.fixed.map((one) => one.key).join('; ')}.`)}`);
    return 0;
  }
  const field = now.groups.flatMap(({ fields }) => fields).find((one) => one.key === key);
  if (!field) throw new Error(`${key} is not a setting this changes. List them with ${ctx.commands.tickets} settings, or change it in ${now.file}.`);
  if (!changing) {
    ctx.log(values.json ? JSON.stringify(field, null, 2) : one(ctx, field));
    return 0;
  }
  if (words.length && values.default) throw new Error('Give a value or --default, not both.');
  const value = values.default ? null : typed(ctx, field, words);
  const { message, committed } = saveSettings(ctx, { version: now.version, changes: { [key]: value } });
  if (values.json) {
    ctx.log(JSON.stringify({ message, committed: committed ?? null }));
    return 0;
  }
  ctx.log(committed === false ? p.warn(message) : p.ok(message));
  if (committed !== undefined && field.ask && (!field.askWhen || field.askWhen === value)) ctx.log(p.dim(field.ask));
  return 0;
}
