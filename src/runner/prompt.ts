/** What an agent is told: the rules, the ticket, the project's current state and any failure to fix. */
import type { Context } from '../context.ts';
import { currentState, logSettings } from '../release/log.ts';
import type { Ticket } from '../tickets/schema.ts';
import { ticketPath } from '../tickets/store.ts';
import { ticketContext } from '../tickets/views.ts';

/** The rules used when the config gives none. */
export function defaultRules(ctx: Context): string[] {
  const { version, paths, ports, verify } = ctx.config;
  const kinds = Object.keys(verify.commands);
  return [
    'Implement {ticketId} only. Follow {guide} if the project has it. The ticket is below; its file is {ticketPath}. Use any existing changes in the checkout and start with the remaining work.',
    kinds.length
      ? `Read targeted source ranges and search with limits. Run only the focused checks your change affects, with {verify} <${kinds.join('|')}> <arguments>. The runner's gate runs the full checks, so don't run the whole suite yourself.`
      : 'Read targeted source ranges and search with limits. Run only the focused checks your change affects. The runner\'s gate runs the full checks, so don\'t run the whole suite yourself.',
    ...ports?.reserved.length ? ['Never use these ports: {reservedPorts}.'] : [],
    'The runner owns ticket status, Git and releases: don\'t commit, switch branches or move the ticket. Set checked to true in the ticket file for each criterion your work verified or the gate will verify.',
    ...version.source === 'none' ? [] : ['{versionSource} is already {version}; don\'t change the version.'],
    ...paths.log === undefined ? [] : ['{logPath} has this ticket\'s log entry open. Replace its TODO lines (Built, Checked) with what you built and the checks you actually ran.'],
    'Return ready only when the full gate is the only check left. Otherwise return blocked. If the only open criterion needs the owner\'s approval, record each file they must look at with {tickets} review <id> add <path> <what to check>, and return blocked. In handoff, say what passed, what remains, and the exact next command or blocker.',
  ];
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
    ...(prompt.rules ?? defaultRules(ctx)).map((rule) => rule.replace(/\{(\w+(?::[\w-]+)?)\}/g, (match, key: string) =>
      Object.hasOwn(variables, key) ? variables[key]! : match)),
    ticketContext(ctx, ticket),
    state && `${log.stateHeading}\n${state}`,
    takeover,
    gateFailure && `The runner's previous gate failed. Fix this first; consult the log only if the excerpt is not enough.\n${gateFailure}`,
  ].filter(Boolean).join('\n\n');
}
