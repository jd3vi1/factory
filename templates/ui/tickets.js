/** Every ticket, grouped by where it stands, with a search, filters and a selection to build or move together. */
import { Offline, agentName, app, ask, bar, button, can, canAct, card, clear, count, dim, el, field, go, icon, list, navigate, redraw, remember, send, tag, toast } from './core.js';

export const title = 'Tickets';
export const tab = 'tickets';
export const needsRows = true;

/** Long groups are cut here, so that hundreds of tickets stay quick on a phone. */
const SHOWN = 30;
const GROUPS = [['needs', 'Needs you'], ['building', 'Being built'], ['next', 'Up next'], ['later', 'Later'], ['finished', 'Finished'], ['against', 'Decided against']];
const FOLDED = { finished: 'finished', against: 'decided against' };
const FILTERS = ['epic', 'priority', 'type', 'agent'];
const state = () => remember('tickets', { q: '', epic: '', priority: '', type: '', agent: '', picking: false, picked: [], open: {}, all: {}, report: null });
const wide = () => matchMedia('(min-width: 900px)').matches;
const ASKS = { answer: 'Question', approve: 'Ready to review', merge: 'Ready to merge' };
const HALTS = { limit: 'Out of usage', answered: 'Ready to go on', stopped: 'Stopped' };

function status(row) {
  if (row.group === 'building') return [row.checking ? 'Checking' : 'Building', 'info'];
  if (row.group === 'needs') {
    if (row.needs === 'answer' && row.plan) return ['Plan to approve', 'warn'];
    return row.needs ? [ASKS[row.needs], row.needs === 'merge' ? 'good' : 'warn'] : [HALTS[row.stopped], row.stopped === 'stopped' ? 'bad' : 'warn'];
  }
  if (row.group === 'finished') return ['Finished', 'good'];
  if (row.draft && row.group === 'later') return ['Draft to read', 'info'];
  if (row.noDesign && row.group === 'next') return ['Needs its design', 'warn'];
  if (row.waitingOn.length && row.group === 'next') return ['Waiting', ''];
  return [app.today.statuses.find((one) => one.id === row.status)?.label || row.status, ''];
}
const facts = (row) => [row.id, row.priority, row.epic, agentName(row.agent) + (row.model ? ' ' + row.model : ''),
  row.waitingOn.length && 'waits for ' + row.waitingOn.join(', '), row.noDesign && 'needs its design first',
  row.checking && 'check ' + row.checking.index + ' of ' + row.checking.of + ': ' + row.checking.step,
  !row.live && row.lastOutcome && 'last run: ' + row.lastOutcome.toLowerCase(), row.version && 'in ' + row.version].filter(Boolean).join(', ');

function pick(id, on) {
  const s = state();
  s.picked = on ? [...new Set([...s.picked, id])] : s.picked.filter((one) => one !== id);
  // What is selected is remembered here, not in the box itself.
  clear('pick:' + id);
  redraw();
}

function line(row, selecting) {
  const [words, tone] = status(row);
  const end = wide();
  const open = el('a', { className: 'open grow', href: '#/ticket/' + encodeURIComponent(row.id), key: 'row:' + row.id },
    el('span', { className: 'grow' }, el('strong', null, row.title), el('span', { className: 'dim small' }, facts(row)), !end && el('span', { className: 'small' }, tag(words, tone))),
    end && tag(words, tone), icon('next'));
  if (!selecting) return open;
  const possible = can(row, 'run') || can(row, 'move');
  return el('div', { className: 'bar' }, el('label', { className: 'switch' }, el('input', { type: 'checkbox', key: 'pick:' + row.id, aria: 'Select ' + row.id, disabled: !possible, checked: state().picked.includes(row.id), onchange: (event) => pick(row.id, event.target.checked) })), open);
}

function shownRows(today, rows) {
  const s = state(), query = s.q.trim().toLowerCase();
  const found = [...rows.values()].filter((row) => FILTERS.every((name) => !s[name] || row[name] === s[name])
    && (!query || [row.id, row.title, row.epic, row.type, row.priority, agentName(row.agent)].join(' ').toLowerCase().includes(query)));
  const number = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true });
  const rank = (row) => today.priorities.indexOf(row.priority);
  const asked = (row) => ['answer', 'approve', 'merge'].indexOf(row.needs) + 1 || 4;
  const order = { needs: (a, b) => asked(a) - asked(b) || number(a, b), finished: (a, b) => number(b, a), against: (a, b) => number(b, a) };
  return Object.fromEntries(GROUPS.map(([id]) => [id, found.filter((row) => row.group === id).sort(order[id] || ((a, b) => rank(a) - rank(b) || number(a, b)))]));
}

function group([id, name], rows, selecting) {
  const s = state(), fold = FOLDED[id], open = !fold || s.open[id] || Boolean(s.q.trim());
  if (!rows.length) return null;
  const toggle = fold && !s.q.trim() && button((open ? 'Hide ' : 'Show ') + rows.length + ' ' + fold, () => { s.open[id] = !open; redraw(); }, { className: 'quiet', key: 'fold:' + id });
  if (!open) return el('section', null, bar(toggle));
  const limit = s.all[id] ? rows.length : SHOWN;
  return el('section', null, el('h2', null, name + ', ' + rows.length), toggle && bar(toggle), list(rows.slice(0, limit).map((row) => line(row, selecting))),
    rows.length > limit && button('Show all ' + rows.length, () => { s.all[id] = true; redraw(); }, { key: 'all:' + id }));
}

function search(today, rows) {
  const s = state();
  const type = (event) => {
    if (event.isComposing) return;
    const { value, selectionStart, selectionEnd } = event.target;
    s.q = value;
    redraw();
    document.querySelector('[data-key="search"]')?.setSelectionRange(selectionStart, selectionEnd);
  };
  const menu = (name, label, all, options) => field({ key: 'filter:' + name, label, value: s[name], options: [['', all], ...options], onchange: (event) => { s[name] = event.target.value; redraw(); } });
  const epics = [...new Set([...rows.values()].map((row) => row.epic).concat(s.epic || []))].sort((a, b) => a.localeCompare(b));
  const more = FILTERS.slice(1).filter((name) => s[name]).length;
  return [
    el('input', { type: 'search', key: 'search', value: s.q, placeholder: 'Search tickets', aria: 'Search tickets', oninput: type, oncompositionend: type }),
    el('div', { className: 'pair' }, menu('epic', 'Epic', 'All epics', epics), menu('priority', 'Priority', 'All priorities', today.priorities)),
    el('details', { key: 'more-filters', open: more > 0 }, el('summary', { key: 'more-filters-summary' }, 'Type and agent'),
      el('div', { className: 'pair' }, menu('type', 'Type', 'All types', today.types), menu('agent', 'Agent', 'All agents', today.agents.map((one) => [one.id, one.name])))),
  ];
}
function reset() {
  Object.assign(state(), { q: '', epic: '', priority: '', type: '', agent: '' });
  clear('search', ...FILTERS.map((name) => 'filter:' + name));
  redraw();
}

function move(ids) {
  const s = state(), statuses = app.today.statuses.filter((one) => !one.asks);
  ask({
    title: 'Move ' + count(ids.length, 'ticket'), label: 'Move',
    note: 'Moving to ' + statuses.filter((one) => one.closed).map((one) => one.label).join(' or ') + ' closes a ticket without running it, and tickets that depend on it stop waiting. A finished branch is not merged.',
    fields: [{ key: 'status', label: 'Move to', options: statuses.map((one) => [one.id, one.label]) }],
    submit: async ({ status: to }) => {
      const failed = [];
      let moved = 0, lost = false;
      for (const id of ids) {
        const row = app.rows.get(id);
        if (lost) failed.push([id, 'not tried']);
        else if (!row?.can.includes('move')) failed.push([id, 'cannot be moved now']);
        else {
          try { await send({ action: 'move', id, status: to }, { quiet: true }); moved++; } catch (error) {
            failed.push([id, error.message]);
            lost = error instanceof Offline;
          }
        }
      }
      const name = statuses.find((one) => one.id === to).label;
      const words = 'Moved ' + moved + ' of ' + count(ids.length, 'ticket') + ' to ' + name + '.';
      s.report = failed.length ? { words, failed: failed.map(([id, why]) => (why.startsWith(id) ? why : id + ': ' + why)) } : null;
      s.picked = failed.map(([id]) => id);
      toast(words);
      redraw();
    },
  });
}

export function render({ today, rows }) {
  const s = state(), acting = canAct(), selecting = acting && (s.picking || wide());
  const groups = shownRows(today, rows);
  const chosen = selecting ? s.picked.map((id) => rows.get(id)).filter(Boolean) : [];
  const runnable = chosen.filter((row) => can(row, 'run'));
  const found = Object.values(groups).some((one) => one.length);
  const filtered = s.q || FILTERS.some((name) => s[name]);
  const body = [
    el('h1', null, 'Tickets'),
    acting && bar(
      !wide() && button(s.picking ? 'Done selecting' : 'Select', () => { s.picking = !s.picking; if (!s.picking) s.picked = []; redraw(); }, { key: 'select' }),
      go('Build the queue', 'build', { className: 'button primary' }),
      s.epic && go('New ticket in ' + s.epic, 'new?epic=' + encodeURIComponent(s.epic))),
    ...search(today, rows),
    s.report && card(el('p', { className: 'warn' }, s.report.words), list(s.report.failed.map((one) => el('p', { className: 'small' }, one))), bar(button('Close this', () => { s.report = null; redraw(); }))),
    chosen.length > 0 && el('p', { className: 'small', role: 'status' }, chosen.length + ' selected. ' + (runnable.length === chosen.length ? '' : runnable.length ? 'Only ' + runnable.length + ' can be built now.' : 'None can be built now.')),
    ...GROUPS.map((one) => group(one, groups[one[0]], selecting)),
    !found && card(el('p', null, rows.size ? 'No ticket matches.' : 'There are no tickets yet.'),
      rows.size ? filtered && bar(button('Clear the filters', reset)) : acting && bar(go('Write the first one', 'new', { className: 'button primary' }))),
    !acting && dim(today.readOnly ? 'This board is read-only.' : 'Changes need the board and its key.'),
  ];
  const foot = chosen.length > 0 && [
    button('Clear', () => { s.picked = []; redraw(); }, { key: 'clear' }),
    button('Move ' + chosen.length, () => move(chosen.map((row) => row.id)), { key: 'move', disabled: app.busy }),
    button(runnable.length ? 'Build ' + runnable.length : 'Nothing to build', () => navigate('build?ids=' + runnable.map((row) => encodeURIComponent(row.id)).join(',')), { key: 'build', className: 'primary', disabled: !runnable.length }),
  ];
  return { body, foot: foot || [] };
}
