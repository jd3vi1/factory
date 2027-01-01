/** Every ticket, grouped by where it stands, with a search, filters and a selection to build or move together. */
import { Offline, agentName, app, ask, bar, button, can, canAct, card, chip, clear, count, dim, el, field, go, icon, isWide, list, meter, navigate, redraw, remember, send, toast, together, typeTag } from './core.js';

export const title = 'Tickets';
export const tab = 'tickets';
export const needsRows = true;

/** Long groups are cut here, so that hundreds of tickets stay quick on a phone. */
const SHOWN = 30;
/** What the list can show, each with whether a ticket belongs to it. */
const VIEWS = [
  ['open', 'All open', (row) => row.station],
  ['waiting', 'Waiting', (row) => row.station === 'waiting'],
  ['ready', 'Can start', (row) => row.station === 'start'],
  ['building', 'Building', (row) => row.station === 'building'],
  ['yours', 'Your turn', (row) => row.station === 'yours'],
  ['finished', 'Finished', (row) => closed(row)],
];
const closed = (row) => row.group === 'finished' || row.group === 'against';
const FILTERS = ['epic', 'priority', 'type', 'agent'];
const state = () => remember('tickets', { q: '', epic: '', priority: '', type: '', agent: '', picking: false, picked: [], view: 'open', all: {}, report: null });
const facts = (row) => [row.live && row.of > 0 && row.met + ' of ' + row.of + ' criteria met',
  row.checking && 'check ' + row.checking.index + ' of ' + row.checking.of + ': ' + row.checking.step, row.frees > 0 && !closed(row) && count(row.frees, 'ticket') + ' behind it',
  row.version && 'in ' + row.version].filter(Boolean).join(', ');
const lastRun = (row) => (!row.live && !closed(row) && row.lastOutcome ? el('span', { className: 'last ' + (/limit/i.test(row.lastOutcome) ? 'warn' : /passed/i.test(row.lastOutcome) ? 'good' : 'bad') }, el('span', { className: 'hide' }, 'last run: '), row.lastOutcome.toLowerCase()) : el('span', { className: 'last' }));

function pick(id, on) {
  const s = state();
  s.picked = on ? [...new Set([...s.picked, id])] : s.picked.filter((one) => one !== id);
  // What is selected is remembered here, not in the box itself.
  clear('pick:' + id);
  redraw();
}

const address = (row) => '#/ticket/' + encodeURIComponent(row.id);
function line(row, selecting, title = el('strong', null, row.title), note = facts(row)) {
  const open = el('a', { className: 'open grow ticket', href: address(row), key: 'row:' + row.id }, el('span', { className: 'id dim small' }, row.id),
    el('span', { className: 'grow' }, title, el('span', { className: 'dim small' }, note)), typeTag(row), el('span', { className: 'priority small' }, row.priority), lastRun(row), chip(row));
  if (!selecting) return open;
  const possible = can(row, 'run') || can(row, 'queue') || can(row, 'move');
  return el('div', { className: 'bar' }, el('label', { className: 'switch' }, el('input', { type: 'checkbox', key: 'pick:' + row.id, aria: 'Select ' + row.id, disabled: !possible, checked: state().picked.includes(row.id), onchange: (event) => pick(row.id, event.target.checked) })), open);
}
/** A drawing and what is built from it: two rows under one title, each with its own state. */
const pair = (design, build) => [line(design, false, el('strong', null, build.title), 'The design'), line(build, false, null, ['The build', facts(build)].filter(Boolean).join(', '))];

function shownRows(today, rows) {
  const s = state(), query = s.q.trim().toLowerCase();
  const number = (a, b) => a.id.localeCompare(b.id, undefined, { numeric: true });
  const rank = (row) => today.priorities.indexOf(row.priority);
  const found = [...rows.values()].filter((row) => FILTERS.every((name) => !s[name] || row[name] === s[name])
    && (!query || [row.id, row.title, row.epic, row.type, row.priority, agentName(row.agent), row.work?.title].join(' ').toLowerCase().includes(query)));
  return Object.fromEntries(VIEWS.map(([id, , belongs]) => [id, found.filter(belongs).sort(id === 'finished' ? (a, b) => number(b, a) : (a, b) => rank(a) - rank(b) || number(a, b))]));
}

const URGENT = (row) => (row.group === 'needs' || row.loose ? 0 : row.group === 'building' ? 1 : row.group === 'next' ? 2 : 3);
/** The open tickets by piece of work, what waits for a person first, and then those that stand alone. */
function byWork(found, rows) {
  const groups = new Map();
  for (const row of found) if (row.work) groups.set(row.work.id, [...groups.get(row.work.id) || [], row]);
  const works = [...groups].map(([id, members]) => {
    const all = [...rows.values()].filter((row) => row.work?.id === id);
    return { id, title: members[0].work.title, members, done: all.filter(closed).length, of: all.length, first: Math.min(...members.map(URGENT)) };
  }).sort((a, b) => a.first - b.first);
  const alone = found.filter((row) => !row.work);
  const lone = [];
  const pieces = works.map(({ id, title, members, done, of }) => {
    const paired = new Set(), lines = [];
    for (const row of members) {
      const build = row.builds && (rows.get(row.builds));
      if (build) { paired.add(row.id).add(build.id); lines.push([URGENT(row) < URGENT(build) ? row : build, pair(row, build)]); }
    }
    for (const row of members) if (!paired.has(row.id)) lines.push([row, line(row, false)]);
    lines.sort(([a], [b]) => (b.mode === 'plan') - (a.mode === 'plan') || members.indexOf(a) - members.indexOf(b));
    // One line says it all.
    if (lines.length === 1) { lone.push(lines[0]); return null; }
    return el('section', { className: 'work' }, el('div', { className: 'bar' }, el('h2', { className: 'grow' }, title), dim(done + ' of ' + of + ' finished')), done > 0 && meter(Math.round(100 * done / of), '', title + ', finished'), shorter('work:' + id, lines.map(([, node]) => node)));
  }).filter(Boolean);
  const singles = [...lone, ...alone.map((row) => [row, line(row, false)])].sort(([a], [b]) => URGENT(a) - URGENT(b));
  return [...pieces, singles.length > 0 && el('section', null, pieces.length > 0 && el('h2', null, 'On their own'), shorter('alone', singles.map(([, node]) => node)))];
}
function shorter(key, nodes) {
  const s = state(), limit = s.all[key] ? nodes.length : SHOWN;
  const heads = el('div', { className: 'ticket heads', ariaHidden: 'true' }, ['ID', 'Ticket', 'Type', 'Pri.', 'Last run', 'Where it stands'].map((one) => el('span', null, one)));
  return [!s.picking && heads, list(nodes.slice(0, limit)), nodes.length > limit && button('Show all ' + nodes.length, () => { s.all[key] = true; redraw(); }, { key: 'all:' + key })];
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
  const more = FILTERS.filter((name) => s[name]).length;
  const box = el('div', { className: 'search' }, icon('search'), el('input', { type: 'search', key: 'search', value: s.q, placeholder: 'Search tickets', aria: 'Search tickets', oninput: type, oncompositionend: type }));
  const menus = [menu('epic', 'Epic', 'All epics', epics), menu('priority', 'Priority', 'All priorities', today.priorities),
    menu('type', 'Type', 'All types', today.types), menu('agent', 'Agent', 'All agents', today.agents.map((one) => [one.id, one.name]))];
  if (isWide()) return [el('div', { className: 'filters' }, box, menus)];
  return [
    box,
    el('details', { key: 'more-filters', open: more > 0 }, el('summary', { key: 'more-filters-summary' }, more ? count(more, 'filter') + ' on' : 'Filter by epic, priority, type or agent'),
      el('div', { className: 'pair' }, menus)),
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
  const s = state(), acting = canAct(), selecting = acting && s.picking;
  const views = shownRows(today, rows), shown = views[s.view];
  const chosen = selecting ? s.picked.map((id) => rows.get(id)).filter(Boolean) : [];
  const { now, then, left } = together(chosen), runnable = [...now, ...then];
  const says = [now.length > 0 && count(now.length, 'ticket') + (now.length === 1 ? ' starts' : ' start') + ' first', then.length > 0 && then.length + ' after what ' + (then.length === 1 ? 'it waits' : 'they wait') + ' for', left.length > 0 && left.length + ' cannot be built now'].filter(Boolean).join(', ');
  const filtered = s.q || FILTERS.some((name) => s[name]);
  const body = [
    el('div', { className: 'head' }, el('h1', null, 'Tickets'), acting && bar(
      button(s.picking ? 'Done selecting' : 'Select several', () => { s.picking = !s.picking; if (!s.picking) s.picked = []; redraw(); }, { key: 'select' }),
      go('Build the queue', 'build'),
      s.epic && go('New ticket in ' + s.epic, 'new?epic=' + encodeURIComponent(s.epic)))),
    // Building is there only while something is.
    el('div', { className: 'stations', role: 'group', aria: 'Which tickets' }, VIEWS.filter(([id]) => id !== 'building' || views[id].length || s.view === id).map(([id, label]) => button([label, el('span', { className: 'num' }, String(views[id].length))], () => { s.view = id; redraw(); }, { key: 'view:' + id, ariaPressed: String(s.view === id) }))),
    ...search(today, rows),
    s.report && card(el('p', { className: 'warn' }, s.report.words), list(s.report.failed.map((one) => el('p', { className: 'small' }, one))), bar(button('Close this', () => { s.report = null; redraw(); }))),
    chosen.length > 0 && el('p', { className: 'small', role: 'status' }, chosen.length + ' selected. ' + (now.length === chosen.length ? '' : runnable.length ? says + '.' : 'None can be built now.')),
    // While several are picked, each has a line of its own.
    ...(s.view === 'finished' || selecting ? shorter(s.view, shown.map((row) => line(row, selecting))) : byWork(shown, rows)).filter((one) => shown.length && one),
    !shown.length && card(el('p', null, filtered ? 'No ticket here matches.' : rows.size ? { yours: 'Nothing waits on you.', waiting: 'Nothing is waiting.', building: 'Nothing is being built.', ready: 'Nothing can start now. What is open waits for something else.' }[s.view] || 'There is nothing here.' : 'There are no tickets yet.'),
      rows.size ? filtered && bar(button('Clear the filters', reset)) : acting && bar(go('Write the first one', 'new', { className: 'button primary' }))),
    !acting && dim(today.readOnly ? 'This board is read-only.' : 'Changes need the board and its key.'),
  ];
  const foot = chosen.length > 0 && [
    button('Clear', () => { s.picked = []; redraw(); }, { key: 'clear' }),
    button('Move ' + chosen.length, () => move(chosen.map((row) => row.id)), { key: 'move', disabled: app.busy }),
    button(runnable.length ? 'Build ' + runnable.length : 'See why not', () => navigate('build?ids=' + chosen.map((row) => encodeURIComponent(row.id)).join(',')), { key: 'build', className: 'primary', disabled: !chosen.length }),
  ];
  return { body, foot: foot || [] };
}
