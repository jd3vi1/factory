/** The grouped ticket list. */
import { styleText } from 'node:util';
import type { Context } from '../context.ts';
import { agentLabels, formatCosts, formatStats, formatLimits, formatSeconds, formatTokens, summarizeAgentUsage, type AgentAttempt, type UsageSummary } from '../usage/usage.ts';
import { isClosed, matchesEpic } from './queue.ts';
import { vocabulary, type Status, type Ticket } from './schema.ts';

const LABEL_WIDTH = 'Tokens  '.length;

function coverage(count: number, runs: number): string {
  return count === runs ? '' : ` (${count}/${runs} runs)`;
}

/** The labelled rows shown under a ticket with recorded runs. */
function usageFields(attempts: readonly AgentAttempt[]): [string, string][] {
  if (!attempts.length) return [];
  const summary = summarizeAgentUsage(attempts);
  const { runs, passed, reported, costed } = summary;
  const time = formatSeconds(summary.seconds) + ' agent' + (summary.gateSeconds ? ` + ${formatSeconds(summary.gateSeconds)} check` : '');
  const limits = attempts.at(-1)?.limits;
  return [
    ['Runs', [`${runs}, ${passed} passed`, time, agentLabels(attempts).join(' | ')].join(' · ')],
    ['Tokens', reported ? formatTokens(summary.tokens) + coverage(reported, runs) : 'not reported'],
    ['Cost', costed ? formatCosts(summary.costs) + coverage(costed, runs) : 'not reported'],
    ...(summary.measured ? [['Calls', formatStats(summary) + coverage(summary.measured, runs)] satisfies [string, string]] : []),
    ...(limits ? [['Limits', (runs > 1 ? 'last run: ' : '') + formatLimits(limits)] satisfies [string, string]] : []),
  ];
}

export function totalsLine(summary: UsageSummary, tickets: number): string {
  return [
    `Agent usage: ${summary.runs} ${summary.runs === 1 ? 'run' : 'runs'} on ${tickets} ${tickets === 1 ? 'ticket' : 'tickets'}`,
    summary.reported ? formatTokens(summary.tokens) : '',
    summary.costed ? formatCosts(summary.costs) : '',
  ].filter(Boolean).join(' · ');
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (let word of text.trim().split(/\s+/)) {
    if (line && line.length + word.length + 1 > width) {
      lines.push(line);
      line = '';
    }
    while (word.length > width) {
      lines.push(word.slice(0, width));
      word = word.slice(width);
    }
    line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

export function renderTicketList(
  ctx: Context, tickets: readonly Ticket[],
  { epic, status, columns = 112, styled = false }: { epic?: string; status?: Status; columns?: number; styled?: boolean } = {},
): string {
  const visible = tickets.filter((ticket) => matchesEpic(ticket, epic) && (!status || ticket.status === status));
  if (!visible.length) {
    const scope = status ? ` with status ${status}` : '';
    const filter = epic ? ` in epics matching "${epic}"` : '';
    return `No tickets${scope}${filter}.`;
  }

  const { priorities, types, statuses, statusNames } = vocabulary(ctx.config);
  const width = Math.max(columns, 34);
  const bold = (text: string) => styled ? styleText('bold', text) : text;
  const dim = (text: string) => styled ? styleText('dim', text) : text;
  const closed = visible.filter((ticket) => isClosed(ctx, ticket)).length;
  const heading = `${visible.length} ${visible.length === 1 ? 'ticket' : 'tickets'}`;
  const counts = status ? '' : ` · ${visible.length - closed} open · ${closed} closed`;
  const lines = wrap(heading + counts + (epic ? ` · Epic matches "${epic}"` : ''), width).map(bold);
  const idWidth = Math.min(Math.floor(width / 3), Math.max('Ticket'.length, ...visible.map(({ id }) => id.length)));
  const priorityWidth = Math.min(Math.floor(width / 4), Math.max('Pri'.length, ...priorities.map((priority) => priority.length)));
  const indent = ' '.repeat(2 + idWidth + 2 + priorityWidth + 2);
  const detailWidth = width - indent.length;
  const typeWidth = Math.max(...types.map((type) => type.length));
  const epicWidth = Math.min(26, Math.max('Epic'.length, ...visible.map((ticket) => ticket.epic.length)));
  const versionWidth = Math.max('Release'.length, ...visible.map((ticket) => ticket.version?.length ?? 0));
  const wideTitleWidth = detailWidth - typeWidth - epicWidth - versionWidth - 6;
  const wide = wideTitleWidth >= 32;
  const widths = wide
    ? [idWidth, priorityWidth, wideTitleWidth, typeWidth, epicWidth, versionWidth]
    : [idWidth, priorityWidth, detailWidth];
  const tableRow = (cells: string[]) => '  ' + cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ').trimEnd();
  const labels = wide ? ['Ticket', 'Pri', 'Title', 'Type', 'Epic', 'Release'] : ['Ticket', 'Pri', 'Title'];
  for (const group of statuses) {
    const rows = visible.filter((ticket) => ticket.status === group);
    if (!rows.length) continue;
    lines.push('', bold(`${statusNames[group]} (${rows.length})`), bold(tableRow(labels)), tableRow(widths.map((size) => '─'.repeat(size))));
    for (const ticket of rows) {
      const cells = wide
        ? [ticket.id, ticket.priority, ticket.title, ticket.type, ticket.epic, ticket.version ?? '']
        : [ticket.id, ticket.priority, ticket.title];
      const wrappedCells = cells.map((cell, index) => wrap(cell, widths[index]!));
      const height = Math.max(...wrappedCells.map((cell) => cell.length));
      for (let line = 0; line < height; line++) {
        lines.push(tableRow(wrappedCells.map((cell) => cell[line] ?? '')));
      }
      if (!wide) {
        const metadata = [ticket.type, ticket.epic, ticket.version].filter(Boolean).join(' · ');
        lines.push(...wrap(metadata, detailWidth).map((line) => indent + line));
      }

      for (const [label, value] of usageFields(ticket.agentUsage ?? [])) {
        const [first, ...rest] = wrap(value, detailWidth - LABEL_WIDTH);
        lines.push(indent + dim(label.padEnd(LABEL_WIDTH)) + first, ...rest.map((line) => indent + ' '.repeat(LABEL_WIDTH) + line));
      }
    }
  }
  const used = visible.filter((ticket) => ticket.agentUsage?.length);
  if (used.length) {
    const summary = summarizeAgentUsage(used.flatMap((ticket) => ticket.agentUsage!));
    lines.push('', ...wrap(totalsLine(summary, used.length), width).map(bold), ...wrap(`Breakdown: ${ctx.commands.tickets} usage`, width).map(dim));
  }
  return lines.join('\n');
}
