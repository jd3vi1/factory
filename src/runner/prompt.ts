/** What an agent is told: the rules, the ticket, the project's current state and any failure to fix. */
import type { Context } from '../context.ts';
import { defaultPromptRules } from '../init/templates.ts';
import { currentState, logSettings } from '../release/log.ts';
import { approvalCriteria } from '../tickets/review.ts';
import type { Ticket } from '../tickets/schema.ts';
import { ticketPath } from '../tickets/store.ts';
import { ticketContext } from '../tickets/views.ts';

/** What the runner knows about this run, whatever rules the project uses. */
function runFacts(ctx: Context, ticket: Ticket, version: string): string {
  const { version: { source }, paths, ports, verify, quickCheck, commands } = { ...ctx.config, commands: ctx.commands };
  const kinds = Object.keys(verify.commands);
  return [
    `Ticket file: ${ticketPath(ctx, ticket)}. Use any existing changes in the checkout and start with the remaining work.`,
    version && `${source} is already ${version}; don't change the version.`,
    paths.log !== undefined && `${paths.log} has this ticket's log entry open. Replace its TODO lines (Built, Checked) with what you built and the checks you actually ran.`,
    kinds.length && `Focused checks: ${commands.verify} <${kinds.join('|')}> <arguments>.`,
    quickCheck.length && `Before returning ready, run these once: ${quickCheck.map(({ run }) => `\`${run.join(' ')}\``).join(', ')}.`,
    ports?.reserved.length && `Never use these ports: ${ports.reserved.join(', ')}.`,
    approvalCriteria(ticket).length && `If the only open criterion needs the owner's approval, record each file they must look at with ${commands.tickets} review ${ticket.id} add <path> <what to check>, and return blocked.`,
  ].filter(Boolean).join('\n');
}

export function buildPrompt(
  ctx: Context, ticket: Ticket,
  { progress = '', version = '', gateFailure = '', takeover = '' }: { progress?: string; version?: string; gateFailure?: string; takeover?: string },
): string {
  const { paths, ports, prompt, commands } = ctx.config;
  const log = logSettings(ctx.config);
  const variables: Record<string, string> = {
    ticketId: ticket.id, ticketPath: ticketPath(ctx, ticket), version, guide: paths.guide,
    stateHeading: log?.stateHeading ?? '', logPath: log?.path ?? '', versionSource: ctx.config.version.source,
    reservedPorts: ports?.reserved.join(', ') ?? '',
    tickets: commands.tickets, run: commands.run, verify: commands.verify,
    ...Object.fromEntries(Object.entries(ports?.probe ?? {}).map(([name, port]) => [`port:${name}`, String(port)])),
  };
  const state = log && currentState(log, progress);
  return [
    ...(prompt.rules ?? defaultPromptRules()).map((rule) => rule.replace(/\{(\w+(?::[\w-]+)?)\}/g, (match, key: string) =>
      Object.hasOwn(variables, key) ? variables[key]! : match)),
    runFacts(ctx, ticket, version),
    ticketContext(ctx, ticket),
    state && `${log.stateHeading}\n${state}`,
    takeover,
    gateFailure && `The runner's previous gate failed. Fix this first; consult the log only if the excerpt is not enough.\n${gateFailure}`,
  ].filter(Boolean).join('\n\n');
}
