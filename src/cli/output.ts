import type { Context } from '../context.ts';
import { decorate, useColor } from '../style.ts';
import { installHint, completionScript, SHELLS, type Shell } from './completion.ts';
import { renderHelp, type Cli } from './help.ts';
import { factoryCli, runCli } from './specs.ts';

export const commandWords = (ctx: Context) => [ctx.commands.tickets, ctx.commands.run, ctx.commands.verify];

export const show = (ctx: Context, text: string) => ctx.log(decorate(text, useColor(), commandWords(ctx)));

export const showHelp = (ctx: Context, cli: Cli, name?: string) =>
  show(ctx, renderHelp(cli, name, { styled: useColor(), columns: process.stdout.columns }));

/** The main command's script, plus one for the run command when it is typed some other way. */
export function printCompletion(ctx: Context, shell: string | undefined): void {
  const main = factoryCli(ctx);
  if (!shell || !SHELLS.includes(shell as Shell)) {
    throw new Error(`Say which shell: ${main.run} completion <${SHELLS.join('|')}>\n${SHELLS.map((x) => `  ${installHint(main, x)}`).join('\n')}`);
  }
  // Completion can hook one word, or a runner and its script; anything longer completes `factory` itself.
  const hookable = (cli: Cli, fallback: string) => (cli.run.split(' ').length <= 2 ? cli : { ...cli, run: fallback });
  process.stdout.write(completionScript(hookable(main, 'factory'), shell as Shell));
  const run = runCli(ctx);
  if (ctx.commands.run !== `${ctx.commands.tickets} run` && run.run.split(' ').length <= 2) process.stdout.write(completionScript(run, shell as Shell));
}
