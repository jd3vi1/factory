/** What an agent is told: the rules, the ticket, the project's current state and any failure to fix. */
import type { Context } from '../context.ts';
import { designRules } from './design.ts';
import { CHANGED } from './gate.ts';
import { portVariable } from './run-ports.ts';
import { defaultPromptRules } from '../init/templates.ts';
import { currentState, logSettings } from '../release/log.ts';
import { releasesInRun } from '../release/when.ts';
import { asksForTickets, proposalRule } from '../tickets/proposals.ts';
import { approvalCriteria } from '../tickets/review.ts';
import type { Ticket } from '../tickets/schema.ts';
import { ticketPath } from '../tickets/store.ts';
import { ticketContext } from '../tickets/views.ts';

/** What the runner knows about this run, whatever rules the project uses. */
function runFacts(ctx: Context, ticket: Ticket, version: string): string {
  const { env } = ctx;
  const perRun = ctx.config.ports?.perRun;
  const { version: { source }, paths, ports, verify, quickCheck, commands } = { ...ctx.config, commands: ctx.commands };
  // The agent has its focused checks for what `{changed}` covers.
  const quick = quickCheck.filter(({ run }) => !run.includes(CHANGED));
  const kinds = Object.keys(verify.commands);
  return [
    `Ticket file: ${ticketPath(ctx, ticket)}. Use any existing changes in the checkout and start with the remaining work.`,
    version && `${source} is already ${version}; don't change the version.`,
    !releasesInRun(ctx.config) && `This project releases after the merge: don't change the version${paths.log === undefined ? '' : ` or ${paths.log}`}, and add no log entry.${paths.log === undefined ? '' : ' Instead, before you return ready, set "logText": { "built": "what you built", "checked": "the checks you actually ran" } in the ticket file, one line each.'}`,
    releasesInRun(ctx.config) && paths.log !== undefined && `${paths.log} has this ticket's log entry open. Replace its TODO lines (Built, Checked) with what you built and the checks you actually ran.`,
    !ticket.design && kinds.length && `Focused checks: ${commands.verify} <${kinds.join('|')}> <arguments>.`,
    perRun && env.FACTORY_PORT_BASE !== undefined && `This checkout has its own ports, ${env.FACTORY_PORT_BASE} to ${Number(env.FACTORY_PORT_BASE) + perRun.size - 1}${Object.keys(ports?.probe ?? {}).map((name) => `, ${name} ${env[portVariable(name)]}`).join('')}. Start servers and tests on these only (FACTORY_PORT_* holds them); others may be in use.`,
    !ticket.design && quick.length && `Before returning ready, run these once: ${quick.map(({ run }) => `\`${run.join(' ')}\``).join(', ')}.`,
    ports?.reserved.length && `Never use these ports: ${ports.reserved.join(', ')}.`,
    (ticket.proposes?.length || asksForTickets(ticket)) && proposalRule(ticketPath(ctx, ticket)),
    !ticket.design && ticket.criteria.length && 'With each criterion you tick, set its "proof" in the ticket file: the test that shows it, or what you ran and saw, in a few words. Leave proof out when nothing shows it.',
    !ticket.design && approvalCriteria(ticket).length && `If the only open criterion needs the owner's approval, record each file they must look at with ${commands.tickets} review ${ticket.id} add <path> <what to check>, and return blocked without a question: the runner asks for the approval. If they have to choose between options, record the files the same way, but return blocked with a question that asks which one and names each option, and set "plain": { "choices": [{ "label": "A: its name", "about": "what it is, in a few words" }] } in the ticket file, one for each option, beside what "plain" holds already: their answer is the approval, so on the next run record the choice and tick that criterion.`,
    ctx.config.plainWords && `Someone who does not program follows this ticket too. Before you return, set "plain" in the ticket file, in everyday words without file names, code or technical terms: { "title": "a few words", "about": "one to three short sentences on what is different for the people who use it", "check": ["what to try or look at, one to four short lines"] }. If you return blocked with a question that has two to four clear answers, add "choices": [{ "label": "the answer in a few words", "about": "what it means" }] there, and leave "choices" out otherwise.`,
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
    ...Object.fromEntries(Object.entries(ports?.probe ?? {}).map(([name, port]) => [`port:${name}`, (ports?.perRun && ctx.env[portVariable(name)]) || String(port)])),
  };
  const state = log && currentState(log, progress);
  return [
    ...(ticket.design ? designRules(ctx, ticket) : prompt.rules ?? defaultPromptRules()).map((rule) => rule.replace(/\{(\w+(?::[\w-]+)?)\}/g, (match, key: string) =>
      Object.hasOwn(variables, key) ? variables[key]! : match)),
    runFacts(ctx, ticket, version),
    ticketContext(ctx, ticket),
    state && `${log.stateHeading}\n${state}`,
    takeover,
    gateFailure && `The runner's previous gate failed. Fix this first; consult the log only if the excerpt is not enough.\n${gateFailure}`,
  ].filter(Boolean).join('\n\n');
}
