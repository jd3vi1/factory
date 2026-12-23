/** `import github`: check the arguments, run the import and say what happened. */
import type { Context } from '../context.ts';
import { importGithub, type ImportResult } from '../import/github.ts';
import { painter, useColor } from '../style.ts';

export type ImportValues = { label?: string; limit?: string; 'dry-run'?: boolean; json?: boolean };

const positive = (text: string) => /^[1-9]\d*$/.test(text) ? Number(text) : undefined;

function parse(ctx: Context, args: string[], { label, limit }: ImportValues) {
  const example = `${ctx.commands.tickets} import github`;
  const [tracker, ...words] = args;
  if (tracker !== 'github') throw new Error(`Only github can be imported: ${example}`);
  const numbers = words.map((word) => {
    const number = positive(word.replace(/^#/, ''));
    if (number === undefined) throw new Error(`"${word}" is not an issue number: ${example} 12 15`);
    return number;
  });
  if (numbers.length && (label !== undefined || limit !== undefined)) throw new Error(`--label and --limit choose from the list; leave them out when naming issues: ${example} ${numbers.join(' ')}`);
  if (limit !== undefined && positive(limit) === undefined) throw new Error(`--limit takes a number above 0: ${example} --limit 10`);
  return { numbers, label, limit: limit === undefined ? undefined : Number(limit) };
}

function report(ctx: Context, { created, skipped, dryRun }: ImportResult): void {
  const p = painter(useColor());
  for (const { id, title, url, path } of created) ctx.log(dryRun ? `Would create a draft: ${title} (${url})` : p.ok(`Created ${id} ${path}`) + `\n  ${title} (${url})`);
  for (const { url, reason } of skipped) ctx.log(p.dim(`Skipped ${url}: ${reason}.`));
  if (!created.length) {
    ctx.log('Nothing to import.');
    return;
  }
  if (dryRun) {
    ctx.log('Nothing was written. Imported tickets are always drafts.');
    return;
  }
  const t = ctx.commands.tickets;
  ctx.log(`\n${created.length} ${created.length === 1 ? 'draft' : 'drafts'}. Nothing runs a draft. Issue text can come from anyone and will reach an agent that has a shell, so read each one first.`
    + `\n  Read it: ${t} show <id>\n  Write any missing criteria in its file, then: ${t} accept <id>`);
}

export function importCommand(ctx: Context, args: string[], values: ImportValues): void {
  const dryRun = values['dry-run'] === true;
  const result = importGithub(ctx, { ...parse(ctx, args, values), dryRun });
  if (values.json) {
    const created = result.created.map(({ id, title, url }) => ({ id, title, url }));
    ctx.log(JSON.stringify({ created, skipped: result.skipped, dryRun }));
  } else report(ctx, result);
}
