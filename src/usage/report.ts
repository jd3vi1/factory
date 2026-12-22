/** The usage report: a table by ticket, by agent and by launch profile. */
import { styleText } from 'node:util';
import type { Context } from '../context.ts';
import { matchesEpic } from '../tickets/queue.ts';
import { totalsLine, wrap } from '../tickets/list.ts';
import type { Ticket } from '../tickets/schema.ts';
import { agentLabel, builderRuns, formatCosts, formatCount, formatLimits, formatSeconds, formatStops, summarizeAgentUsage, type UsageSummary } from './usage.ts';

type Column = { label: string; align?: 'right'; drop?: number };

/** A plain table that drops its lowest-priority columns (highest `drop`) until it fits. */
function table(columns: Column[], rows: string[][], width: number, styled: boolean, totalRow = false): string[] {
  let keep = columns.map((_, index) => index);
  const widthOf = (indexes: number[]) => indexes.reduce((sum, index) =>
    sum + 2 + Math.max(columns[index]!.label.length, ...rows.map((row) => row[index]!.length)), 0);
  while (widthOf(keep) > width) {
    const droppable = keep.filter((index) => columns[index]!.drop !== undefined);
    if (!droppable.length) break;
    const next = droppable.reduce((a, b) => columns[b]!.drop! > columns[a]!.drop! ? b : a);
    keep = keep.filter((index) => index !== next);
  }
  const sizes = keep.map((index) => Math.max(columns[index]!.label.length, ...rows.map((row) => row[index]!.length)));
  const line = (cells: string[]) => '  ' + keep.map((index, position) => {
    const cell = cells[index]!;
    return columns[index]!.align === 'right' ? cell.padStart(sizes[position]!) : cell.padEnd(sizes[position]!);
  }).join('  ').trimEnd();
  const bold = (text: string) => styled ? styleText('bold', text) : text;
  return [bold(line(columns.map(({ label }) => label))), '  ' + sizes.map((size) => '─'.repeat(size)).join('  ')]
    .concat(rows.map(line).map((row, index) => totalRow && index === rows.length - 1 ? bold(row) : row));
}

function usageRow(label: string, summary: UsageSummary, extra: string): string[] {
  const share = summary.tokens.input ? Math.round((summary.tokens.cachedInput / summary.tokens.input) * 100) + '%' : '—';
  return [
    label, String(summary.runs), String(summary.passed),
    formatSeconds(summary.seconds), summary.gateSeconds ? formatSeconds(summary.gateSeconds) : '—',
    summary.reported ? formatCount(summary.tokens.input) : '—', summary.reported ? share : '—',
    summary.reported ? formatCount(summary.tokens.output) : '—',
    summary.costed ? formatCosts(summary.costs) : '—',
    summary.callsPerRun === undefined ? '—' : String(summary.callsPerRun),
    summary.baselineContext === undefined ? '—' : formatCount(summary.baselineContext),
    extra,
  ];
}

/** The `usage` command: one row a ticket with recorded runs, a total, then a row a provider, model and effort. */
export function renderUsageReport(
  ctx: Context, tickets: readonly Ticket[],
  { epic, columns = 112, styled = false }: { epic?: string; columns?: number; styled?: boolean } = {},
): string {
  const used = tickets.filter((ticket) => matchesEpic(ticket, epic) && ticket.agentUsage?.length);
  if (!used.length) return `No agent usage recorded${epic ? ` in epics matching "${epic}"` : ''}.`;
  const width = Math.max(columns, 40);
  const bold = (text: string) => styled ? styleText('bold', text) : text;
  const dim = (text: string) => styled ? styleText('dim', text) : text;
  const attempts = used.flatMap((ticket) => ticket.agentUsage!);
  const total = summarizeAgentUsage(attempts);
  const head: Column[] = [
    { label: 'Ticket' }, { label: 'Runs', align: 'right' }, { label: 'Passed', align: 'right', drop: 3 },
    { label: 'Agent', align: 'right', drop: 5 }, { label: 'Check', align: 'right', drop: 2 },
    { label: 'Input', align: 'right', drop: 7 }, { label: 'Cached', align: 'right', drop: 4 },
    { label: 'Output', align: 'right', drop: 6 }, { label: 'Cost', align: 'right' },
    { label: 'Calls/run', align: 'right', drop: 8 }, { label: 'Start ctx', align: 'right', drop: 9 },
  ];

  const byTicket = used.map((ticket) => usageRow(ticket.id, summarizeAgentUsage(ticket.agentUsage!), (builderRuns(ticket.agentUsage).at(-1) ?? ticket.agentUsage!.at(-1)!).outcome));
  const configurations = [...new Set(attempts.map(agentLabel))];
  const byAgent = configurations.map((label) => usageRow(label, summarizeAgentUsage(attempts.filter((attempt) => agentLabel(attempt) === label)), ''));
  // `lean` runs trim the CLI's tools and skills; `full` and unrecorded runs carry the whole default context.
  const profiles = [...new Set(attempts.map(({ profile }) => profile ?? 'unrecorded'))];
  const byProfile = profiles.map((label) => usageRow(label, summarizeAgentUsage(attempts.filter(({ profile }) => (profile ?? 'unrecorded') === label)), ''));
  const last = attempts.reduce((a, b) => (a.startedAt > b.startedAt ? a : b));
  const stops = formatStops(attempts);
  return [
    ...wrap(totalsLine(total, used.length) + (epic ? ` · Epic matches "${epic}"` : ''), width).map(bold),
    '',
    ...table([...head, { label: 'Last outcome', drop: 1 }], used.length > 1 ? [...byTicket, usageRow('Total', total, '')] : byTicket, width, styled, used.length > 1),
    '',
    bold('By agent'),
    ...table([{ label: 'Agent / model (effort)' }, ...head.slice(1)], byAgent.map((row) => row.slice(0, -1)), width, styled),
    '',
    bold('By launch profile'),
    ...table([{ label: 'Profile' }, ...head.slice(1)], byProfile.map((row) => row.slice(0, -1)), width, styled),
    ...(stops ? ['', ...wrap(`Stopped on: ${stops}`, width)] : []),
    ...(last.limits ? ['', ...wrap(`Latest limits (${last.provider}, ${last.startedAt.slice(0, 10)}): ${formatLimits(last.limits)}`, width)] : []),
    '',
    ...wrap('Calls/run and Start ctx need runs that recorded them (start ctx: tokens on the first request, re-read on every later one).', width).map(dim),
    ...wrap(`Cost marked ≈ is estimated from model rates; other costs are reported by the agent CLI. Details: ${ctx.commands.tickets} show <id>`, width),
  ].join('\n');
}
