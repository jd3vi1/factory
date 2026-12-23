/**
 * The results, read from what each ticket recorded and from the held-back tests. Whatever was not recorded is
 * null here and "unknown" in print, never zero.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ticketFile, tickets } from './tickets.mjs';

const gitIn = (dir, env) => (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The newest record of a ticket: a kept worktree, else its branch, else main. */
function locate(project, ticket) {
  const { dir, git, agent } = project;
  const kept = join(dir, '.claude', 'worktrees', `ticket-${ticket.id}`, ticketFile(ticket));
  const branch = git('for-each-ref', '--format=%(refname)', `refs/heads/${agent}/${ticket.id}`);
  const ref = branch || 'refs/heads/main';
  const text = existsSync(kept) ? readFileSync(kept, 'utf8') : git('show', `${ref}:${ticketFile(ticket)}`);
  return { ref, data: JSON.parse(text) };
}

/** The tests the agent never saw, run on a fresh checkout of its finished branch. */
function heldBack({ root, git, env }, { id, module }, ref) {
  const tree = join(root, 'held-back', id);
  git('worktree', 'add', '--quiet', '--detach', tree, ref);
  mkdirSync(join(tree, 'held-back'), { recursive: true });
  const test = `held-back/${module}.test.mjs`;
  copyFileSync(join(import.meta.dirname, test), join(tree, test));
  const run = spawnSync('node', ['--test', test], { cwd: tree, env, encoding: 'utf8', timeout: 60_000 });
  return { result: run.status === 0 ? 'pass' : 'fail', output: run.status === 0 ? '' : `${run.stdout}${run.stderr}` };
}

/** Null when any run lacks a cost, or they are in different units: a partial sum would read as the whole. */
function addCosts(costs) {
  if (!costs.length || costs.some((cost) => !cost) || new Set(costs.map(({ unit }) => unit)).size > 1) return null;
  return { amount: costs.reduce((sum, { amount }) => sum + amount, 0), unit: costs[0].unit, estimated: costs.some((cost) => cost.estimated || cost.source === 'estimated') };
}

function gateResult(last) {
  if (!last) return null;
  if (last.outcome === 'Check passed') return 'pass';
  return last.stopReason === 'gate' || last.outcome === 'Check failed' ? 'fail' : 'not run';
}

/** What the retry was told, where the agent's prompt was saved (the stub's is), so the output shows the loop. */
function retryFeedback({ dir }, { id }, attempts) {
  const file = join(dir, '.cache', 'ticket-runs', id, 'attempt-2.prompt.txt');
  if (!(attempts > 1) || !existsSync(file)) return null;
  const prompt = readFileSync(file, 'utf8');
  const at = prompt.indexOf('✖ failing tests:');
  return at < 0 ? null : prompt.slice(at).split('\n').filter((line) => line.trim()).slice(0, 10);
}

function row(project, ticket) {
  const { ref, data } = locate(project, ticket);
  const usage = data.agentUsage ?? [];
  const builds = usage.filter(({ role }) => !role);
  const finished = data.status === 'done';
  const check = finished ? heldBack(project, ticket, ref) : { result: 'not run', output: '' };
  return {
    id: ticket.id, title: ticket.title, finished,
    attempts: builds.length || null,
    firstPass: builds.length ? finished && builds.length === 1 : null,
    gate: gateResult(builds.at(-1)),
    heldBack: check.result,
    heldBackOutput: check.output,
    retryFeedback: retryFeedback(project, ticket, builds.length),
    agentSeconds: usage.length ? usage.reduce((sum, { seconds }) => sum + seconds, 0) : null,
    cost: addCosts(usage.map(({ cost }) => cost)),
    needsPerson: !finished || usage.some(({ stopReason }) => stopReason === 'needs-human'),
  };
}

export function collect({ root, dir, env, agent }, wallSeconds) {
  const project = { root, dir, env, agent, git: gitIn(dir, env) };
  const rows = tickets.map((ticket) => row(project, ticket));
  const ran = rows.filter(({ firstPass }) => firstPass !== null);
  return {
    tickets: rows,
    totals: {
      completed: rows.filter(({ finished }) => finished).length,
      total: rows.length,
      firstPass: ran.length ? ran.filter(({ firstPass }) => firstPass).length : null,
      ran: ran.length,
      wallSeconds,
      agentSeconds: rows.every(({ agentSeconds }) => agentSeconds !== null) ? rows.reduce((sum, { agentSeconds }) => sum + agentSeconds, 0) : null,
      cost: addCosts(rows.map(({ cost }) => cost)),
      personNeeded: rows.filter(({ needsPerson }) => needsPerson).length,
    },
  };
}

const known = (value, format = String) => (value === null ? 'unknown' : format(value));
const minutes = (seconds) => (seconds / 60).toFixed(2);
const money = ({ amount, unit, estimated }) => `${estimated ? '≈' : ''}${amount.toFixed(3)} ${unit}`;
const yesNo = (value) => (value ? 'yes' : 'no');

export function format({ tickets: rows, totals }) {
  const table = [
    ['ticket', 'attempts', 'first-pass', 'gate', 'held-back', 'agent min', 'cost'],
    ...rows.map((r) => [r.id, known(r.attempts), known(r.firstPass, yesNo), known(r.gate), r.heldBack, known(r.agentSeconds, minutes), known(r.cost, money)]),
  ];
  const widths = table[0].map((_, column) => Math.max(...table.map((line) => line[column].length)));
  const lines = table.map((line) => line.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd());
  const retries = rows.filter((r) => r.retryFeedback).flatMap((r) => ['', `${r.id} was retried. The second attempt was told:`, ...r.retryFeedback.map((line) => `  ${line}`)]);
  return [
    ...lines,
    ...retries,
    '',
    `Completed:        ${totals.completed}/${totals.total}`,
    `First-pass rate:  ${known(totals.firstPass, (n) => `${n}/${totals.ran} (${Math.round((n / totals.ran) * 100)}%)`)}`,
    `Wall-clock time:  ${minutes(totals.wallSeconds)} min`,
    `Agent time:       ${known(totals.agentSeconds, (s) => `${minutes(s)} min, summed over tickets`)}`,
    `Cost:             ${known(totals.cost, money)}`,
    `Person needed:    ${totals.personNeeded} time(s), not counting your review of the branches`,
  ].join('\n');
}
