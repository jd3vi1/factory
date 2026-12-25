/** The tickets a plan proposes: which of them to make while it is approved, and what became of them afterwards. */
import { button, can, chip, count, el, part, redraw, remember, tag } from './core.js';
import { prose, words } from './reading.js';

const enc = encodeURIComponent;
const openOnes = (ticket) => (ticket.proposes || []).filter((one) => !one.ticket && !one.dropped);
/** Whether there is a list to show. */
export const pickProposals = (ticket) => Boolean(ticket.proposes?.length);
const left = (id) => (remember('left-out', {})[id] ??= []);

/** What is chosen now. `only` is undefined when it is all of them; `blocked` says why the choice cannot be made. */
export function offered(ticket) {
  const open = openOnes(ticket), out = left(ticket.id), keys = open.map(({ key }) => key).filter((key) => !out.includes(key));
  const broken = open.filter(({ key, dependsOn = [] }) => keys.includes(key) && dependsOn.some((other) => out.includes(other)));
  return { open, keys, only: keys.length === open.length ? undefined : keys, blocked: broken.length ? broken.map(({ key }) => key).join(' and ') + (broken.length > 1 ? ' need' : ' needs') + ' a ticket you left out. Include it, or leave ' + (broken.length > 1 ? 'them' : 'it') + ' out too.' : null };
}

export function proposals(ticket) {
  const { proposes } = ticket, out = left(ticket.id), choosing = can(ticket, 'approve') || can(ticket, 'split');
  const { open } = offered(ticket);
  const row = (one) => {
    const { key, title, what, criteria = [], dependsOn = [], ticket: made, dropped } = one, off = out.includes(key);
    const missing = !off && !made && !dropped ? dependsOn.filter((other) => out.includes(other)) : [];
    const about = [
      el('span', { className: 'dim small line' }, [dependsOn.length ? 'After ' + dependsOn.join(', ') : 'Needs nothing else first', count(criteria.length, 'criterion', 'criteria')].join(', ')),
      missing.length > 0 && el('span', { className: 'warn small line' }, 'Needs ' + missing.join(' and ') + ', which you left out'),
    ];
    const head = el('span', { className: 'grow' }, el('strong', null, key + '. ' + title), ...about);
    const link = made && ticket.links.find((other) => other.id === made);
    if (made) return el('a', { className: 'open', href: '#/ticket/' + enc(made), key: 'made:' + made }, el('span', { className: 'grow' }, el('strong', null, title), el('span', { className: 'dim small' }, made)), link ? chip(link.row) : tag('Created', 'good', 'check'));
    if (dropped) return el('div', { className: 'open dim' }, el('span', { className: 'grow' }, title), tag('Left out'));
    const more = (what || criteria.length > 0) && el('details', { key: 'proposal:' + ticket.id + key }, el('summary', { key: 'proposal-summary:' + key }, 'What it covers'),
      el('div', { className: 'stack' }, what && prose(what), criteria.length > 0 && el('ul', { className: 'plain' }, criteria.map((line) => el('li', null, words(line))))));
    return [choosing ? el('label', { className: 'switch' }, el('input', { type: 'checkbox', key: 'propose:' + ticket.id + key, aria: 'Create ' + key + ', ' + title, checked: !off, onchange: ({ target }) => { remember('left-out', {})[ticket.id] = target.checked ? out.filter((other) => other !== key) : [...out, key]; redraw(); } }), head) : head, more];
  };
  return part(open.length ? 'The ' + count(open.length, 'ticket') + ' this creates' : 'Tickets from this plan',
    el('div', { className: 'proposals' }, el('ul', { className: 'list' }, proposes.map((one) => el('li', { className: out.includes(one.key) && !one.ticket ? 'off' : '' }, row(one))))),
    choosing && out.length > 0 && open.length > 0 && el('div', { className: 'bar' }, button('Include all of them', () => { remember('left-out', {})[ticket.id] = []; redraw(); }, { key: 'all-proposals', className: 'quiet' })));
}
