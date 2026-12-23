/** What the runs cost, what they suggest changing, and where the money and time went. Units are never added. */
import { agentName, app, ask, button, can, card, count, dim, el, list, meter, openRow, part, read, send, toast } from './core.js';

export const title = 'Cost';
export const tab = 'cost';
export const needsRows = true;
export const load = async () => (await read('/api/usage')).data;

const money = ({ amount, estimated }, unit) => (estimated ? 'about ' : '') + (unit === 'usd' ? '$' + amount.toFixed(2) : amount.toFixed(1) + ' credits');
const price = (costs) => Object.entries(costs).map(([unit, total]) => money(total, unit)).join(' and ') || 'Not priced';
const time = (seconds) => { const minutes = Math.round(seconds / 60); return minutes < 1 ? seconds + 's' : minutes < 60 ? minutes + 'm' : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm'; };
const day = (iso, options) => new Date(iso).toLocaleDateString(undefined, { timeZone: 'UTC', ...options });
const setup = ({ agent, model, effort }) => [agentName(agent), model, effort].filter(Boolean).join(' ');

const table = (heads, rows) => el('div', { className: 'table' }, el('table', null,
  el('thead', null, el('tr', null, heads.map((head) => el('th', { scope: 'col' }, head)))),
  el('tbody', null, rows.map(([first, ...rest]) => el('tr', null, el('th', { scope: 'row' }, first), rest.map((cell) => el('td', null, cell)))))));

/** A proposed switch, offered for the open tickets of that kind of work that can still be given another agent. */
function change({ workType, from, to, why }, rows) {
  const open = [...rows.values()].filter((row) => row.epic === workType && can(row, 'recommend') && !(row.agent === to.agent && row.model === to.model));
  const effort = app.today.agents.find((one) => one.id === to.agent)?.efforts.includes(to.effort) ? to.effort : undefined;
  const use = () => ask({
    title: 'Give these tickets to ' + setup(to) + '?', label: 'Change ' + count(open.length, 'ticket'),
    note: el('ul', null, open.map((row) => el('li', null, row.id + ' ' + row.title))),
    submit: async () => {
      for (const row of open) await send({ action: 'recommend', id: row.id, agent: to.agent, model: to.model, ...effort && { effort }, why: 'Did better on earlier ' + workType.slice(0, 100) + ' tickets.' }, { quiet: true });
      toast('Changed ' + count(open.length, 'ticket') + '.');
    },
  });
  return el('div', { className: 'bar' }, el('span', { className: 'grow' }, el('strong', null, 'Give ' + workType + ' tickets to ' + setup(to)), dim('Instead of ' + setup(from) + ': ' + why + '.')),
    open.length > 0 && button('Use it for ' + count(open.length, 'open ticket'), use));
}

export function render({ data, rows }) {
  const { runs, seconds, costs, unpriced, since, changes, rules, agents, periods, by, dearest } = data;
  if (!runs) return [el('h1', null, 'No runs yet'), card(dim('Cost and time appear here after the first run.'))];
  const wide = matchMedia('(min-width: 900px)').matches;
  const top = Object.fromEntries(['usd', 'credits'].map((unit) => [unit, Math.max(0, ...periods.map((one) => one.costs[unit]?.amount ?? 0))]));
  const main = top.usd ? 'usd' : 'credits';
  return [
    el('div', null,
      el('h1', null, (unpriced === runs ? 'No price recorded' : price(costs)) + ' for ' + count(runs, 'run')),
      el('p', null, time(seconds) + ' of agent time since ' + day(since, { day: 'numeric', month: 'long' }) + '.')),
    part('Worth changing', changes.length + rules.length > 0 && list([
      ...changes.map((one) => change(one, rows)),
      ...rules.map(({ text: words, tickets }) => el('div', null, el('strong', null, words), dim('Seen on ' + tickets.join(', ') + '. To say it to every agent, add it to prompt.rules in factory.config.json.'))),
    ])),
    part('By agent', table(['Agent', ...wide ? ['Runs', 'First try', 'Time'] : [], 'Cost'], agents.map((one) => {
      const name = agentName(one.agent) + ', ' + one.model, first = one.first.tickets ? one.first.passed + ' of ' + one.first.tickets : 'None';
      // A phone has no room for five columns.
      return wide ? [name, String(one.runs), first, time(one.seconds), price(one.costs)]
        : [el('div', null, name, dim(count(one.runs, 'run') + ', ' + time(one.seconds) + ', first try ' + first.toLowerCase())), price(one.costs)];
    })), unpriced > 0 && dim('Not priced means the agent reported no cost and there is no rate to estimate it from.')),
    part(by === 'week' ? 'By week' : 'By month', table([by === 'week' ? 'Week from' : 'Month', 'Runs', 'Cost'], periods.map((one) => [
      by === 'week' ? day(one.start, { day: 'numeric', month: 'short' }) : day(one.start + '-01', { month: 'short', year: 'numeric' }),
      String(one.runs),
      el('div', null, price(one.costs), one.costs[main] && meter(100 * one.costs[main].amount / top[main], '', 'Share of the dearest')),
    ]))),
    ['usd', 'credits'].map((unit) => dearest[unit].length > 0 && part(unit === 'usd' ? 'Dearest tickets' : 'Dearest tickets in credits',
      list(dearest[unit].map((one) => openRow(one.title, one.id + ', ' + money(one.costs[unit], unit) + ', ' + count(one.runs, 'run') + ', ' + time(one.seconds), 'ticket/' + one.id))))),
  ];
}
