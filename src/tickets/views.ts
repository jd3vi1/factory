/** How one ticket reads: the full page, the brief, the JSON view and the context an agent gets. */
import type { Context } from '../context.ts';
import { agentLabels, formatCosts, formatCount, formatLimits, formatSeconds, formatStarted, formatTokens, summarizeAgentUsage, type AgentAttempt } from '../usage/usage.ts';
import { isClosed } from './queue.ts';
import { vocabulary, type Recommended, type Ticket } from './schema.ts';
import { ticketPath } from './store.ts';

/** `claude opus, high effort: why`, or a line saying there is none. */
export const formatRecommended = (r: Recommended | undefined): string =>
  r ? `${r.agent} ${r.model}${r.effort ? `, ${r.effort} effort` : ''}: ${r.why}` : 'none (the runner\'s defaults)';

/** Compact view for scripts and agents. Full history is available in the source record. */
export function ticketDetails(ctx: Context, ticket: Ticket) {
  const { id, title, type, status, priority, epic, created, what, criteria, notes } = ticket;
  return {
    id, title, type, status, priority, epic, created,
    version: ticket.version ?? null,
    path: ticketPath(ctx, ticket),
    what,
    startHere: ticket.startHere ?? [],
    criteria,
    verify: ticket.verify ?? [],
    scope: ticket.scope ?? '',
    recommended: ticket.recommended ?? null,
    recentNotes: (notes ?? []).slice(-2).map(({ date, text }) => ({ date, text: text.slice(0, 700) })),
  };
}

const formatCriterion = ({ checked, text }: Ticket['criteria'][number]) => '- [' + (checked ? 'x' : ' ') + '] ' + text;
const formatNote = ({ date, text }: NonNullable<Ticket['notes']>[number]) => '- ' + date + ': ' + text;
const list = (entries: string[]) => entries.map((entry) => '- ' + entry).join('\n');
const block = (heading: string, content: string) => content && heading + '\n' + content;

export function ticketContext(ctx: Context, ticket: Ticket): string {
  const { id, title, what, startHere, criteria, verify, scope, recentNotes } = ticketDetails(ctx, ticket);
  const open = criteria.filter(({ checked }) => !checked);
  const done = criteria.length - open.length;
  return [
    id + ' ' + title,
    what,
    ticket.question && ticket.answer && `You asked: ${ticket.question}\nThe owner answered: ${ticket.answer}`,
    ticket.plan?.approved && `Approved plan\n${ticket.plan.text}`,
    block('Start here', list(startHere)),
    ['Remaining criteria (' + done + ' completed)', ...open.map(formatCriterion)].join('\n'),
    block('Verify', list(verify)),
    block('Scope notes', scope),
    block('Recent handoff', recentNotes.map(formatNote).join('\n')),
    `Ticket lookup: ${ctx.commands.tickets} show ${id}`,
  ].filter(Boolean).join('\n\n');
}

function summary(ticket: Ticket): string {
  return [ticket.type, ticket.priority, ticket.status, ticket.draft && 'draft', ticket.epic, ticket.version].filter(Boolean).join(', ');
}

export function brief(ctx: Context, ticket: Ticket): string {
  const { what, criteria, startHere, verify, recentNotes } = ticketDetails(ctx, ticket);
  const first = what.split(/\n\s*\n/)[0] ?? '';
  const links = what.split('\n').filter((line) => /https?:\/\/|^Source files:/i.test(line) && !first.includes(line));
  const open = criteria.filter(({ checked }) => !checked);
  const done = criteria.length - open.length;
  const latest = recentNotes.at(-1);
  const intro = [ticket.id + ' ' + ticket.title, summary(ticket)].join('\n');
  return [
    intro,
    first,
    links.join('\n'),
    block('Start here', list(startHere)),
    criteria.length && ['Done when (' + open.length + ' open' + (done ? ', ' + done + ' ticked' : '') + '):', ...open.map(formatCriterion)].join('\n'),
    block('Verify', list(verify)),
    !isClosed(ctx, ticket) && 'Recommended: ' + formatRecommended(ticket.recommended),
    ticket.status === vocabulary(ctx.config).status.inProgress && latest && 'Latest note: ' + formatNote(latest).slice(2).split('\n')[0],
    `Full ticket: ${ctx.commands.tickets} show ${ticket.id}`,
  ].filter(Boolean).join('\n\n');
}

/** One headline line for a set of attempts: runs, outcomes, time, tokens and cost. */
export function usageHeadline(attempts: readonly AgentAttempt[]): string {
  const summary = summarizeAgentUsage(attempts);
  const { runs, passed, reported, costed } = summary;
  const coverage = (count: number) => count === runs ? '' : ` (${count}/${runs} runs reported)`;
  return [
    `${runs} ${runs === 1 ? 'run' : 'runs'}, ${passed} passed the check`,
    `${formatSeconds(summary.seconds)} agent` + (summary.gateSeconds ? ` + ${formatSeconds(summary.gateSeconds)} check` : ''),
    reported ? formatTokens(summary.tokens) + coverage(reported) : 'tokens not reported',
    costed ? formatCosts(summary.costs) + coverage(costed) : 'cost not reported',
  ].join(' · ');
}

function renderUsage(attempts: AgentAttempt[]): string {
  if (!attempts.length) return '';
  const field = (label: string, value: string) => '    ' + label.padEnd(8) + value;
  const blocks = attempts.map((attempt, index) => {
    const { tokens, cost, limits } = attempt;
    return [
      `#${index + 1}  ${formatStarted(attempt.startedAt)} · ${attempt.agent} · ${attempt.model} · ${attempt.effort} effort → ${attempt.outcome}`,
      ...(attempt.stopReason && attempt.stopReason !== 'passed' ? [field('Stopped', attempt.stopReason)] : []),
      field('Time', `${formatSeconds(attempt.seconds)} agent` + (attempt.sleptSeconds ? ` · slept ${formatSeconds(attempt.sleptSeconds)}` : '') + (attempt.gateSeconds === undefined ? '' : ` · ${formatSeconds(attempt.gateSeconds)} check`) +
        ` · prompt ${formatCount(attempt.promptBytes, true)} bytes`),
      field('Tokens', tokens ? formatTokens(tokens, true) : 'not reported'),
      field('Cost', cost ? `${formatCosts({ [cost.unit]: { amount: cost.amount, estimated: cost.source === 'estimated' } }, true)} (${cost.source}${attempt.partial ? ', partial' : ''}, ${cost.basis})` : 'not reported'),
      ...(limits ? [field('Limits', formatLimits(limits))] : []),
      ...(attempt.commands !== undefined || attempt.trace
        ? [field('Run', [attempt.commands !== undefined && `${attempt.commands} commands`, attempt.trace && `trace ${attempt.trace}`].filter(Boolean).join(' · '))]
        : []),
      ...(attempt.gateFailure ? [field('Gate', 'failed: ' + attempt.gateFailure)] : []),
      ...(attempt.flakyTests?.length ? [field('Gate', 'passed after rerunning timeouts alone: ' + attempt.flakyTests.join('; '))] : []),
    ].join('\n');
  });
  return [
    usageHeadline(attempts),
    ...(agentLabels(attempts).length > 1 ? ['Agents: ' + agentLabels(attempts).join(' | ')] : []),
    ...blocks,
  ].join('\n\n');
}

export function renderTicket(ticket: Ticket): string {
  return [
    ticket.id + ' ' + ticket.title + '\n' + summary(ticket),
    block('## Waiting for your answer', ticket.answer ? '' : ticket.question ?? ''),
    block(ticket.plan?.approved ? '## Plan (approved)' : '## Plan', ticket.plan?.text ?? ''),
    block('## Draws', ticket.design ?? ''),
    block('## What', ticket.what),
    block('## Start here', list(ticket.startHere ?? [])),
    block('## Done when', ticket.criteria.map(formatCriterion).join('\n')),
    block('## Verify', list(ticket.verify ?? [])),
    block('## Scope', ticket.scope ?? ''),
    block('## Recommended', ticket.recommended ? formatRecommended(ticket.recommended) : ''),
    block('## Source', ticket.source?.url ?? ''),
    block('## Notes', (ticket.notes ?? []).map(formatNote).join('\n')),
    block('## Agent usage', renderUsage(ticket.agentUsage ?? [])),
    block('## Drafting', ticket.draftUsage?.length ? usageHeadline(ticket.draftUsage).replace(/, \d+ passed the check/, '') : ''),
  ].filter(Boolean).join('\n\n');
}
