/**
 * What every screen shares: drawing, the way to the server, the parts they are built from, and the address bar.
 *
 * A screen is a module with `render({ today, rows, data, params })`, which returns nodes or `{ body, foot }` and changes
 * nothing. It may also have `load(params)` for data of its own, `live` to load that again with every look at the server,
 * and `needsRows` for the ticket list. `tab` names the menu entry it belongs to. `watch(today, params)` returns the part
 * of `today` it is drawn from, when a redraw for anything else would disturb it.
 */
import { asks, updateNews } from './asks.js';

export const $ = (id) => document.getElementById(id);

/** Ticket text may come from strangers, so it only ever becomes text nodes. */
export function el(tag, props, ...children) {
  const node = document.createElement(tag);
  const { key: name, since, aria, data, ...rest } = props || {};
  Object.assign(node, rest);
  if (name) node.dataset.key = name;
  if (aria) node.setAttribute('aria-label', aria);
  if (data) Object.assign(node.dataset, data);
  if (since) { node.dataset.since = since; node.textContent = ago(since); }
  node.append(...children.flat(4).filter((child) => child !== null && child !== undefined && child !== false && child !== '' && child !== true));
  return node;
}
const SVG = 'http' + '://www.w3.org/2000/svg';
const ICONS = {
  today: 'M4 11l8-7 8 7v9H4z', tickets: 'M4 5h16v5H4zM4 14h16v5H4z', new: 'M12 5v14M5 12h14', runs: 'M7 4l12 8-12 8z',
  project: 'M4 7h16M4 12h16M4 17h16', back: 'M19 12H5M11 6l-6 6 6 6', next: 'M5 12h14M13 6l6 6-6 6', check: 'M5 13l4 4L19 7',
  plan: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7', design: 'M4 20l1-5L16 4l4 4L9 19zM14 6l4 4', build: 'M8 7l-5 5 5 5M16 7l5 5-5 5', ask: 'M4 5h16v11H10l-5 4v-4H4z',
  review: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 100 6 3 3 0 000-6z', merge: 'M6 4v16M18 4v4c0 5-12 3-12 9', stop: 'M6 6h12v12H6z', draft: 'M5 4h14v16H5zM9 9h6M9 13h3',
  clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2', warn: 'M12 4l9 16H3zM12 10v4M12 17v.5', open: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', bad: 'M6 6l12 12M18 6L6 18',
  search: 'M10 4a6 6 0 100 12 6 6 0 000-12zM15 15l5 5',
  feature: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z', bug: 'M8 9h8v7a4 4 0 01-8 0zM9 9a3 3 0 016 0M3 12h5M16 12h5M4 19l4-3M20 19l-4-3M4 6l4 3M20 6l-4 3',
  chore: 'M4 20l9-9M13 11a5 5 0 016-7l-3 3 1 3 3 0 1-2a5 5 0 01-8 3', other: 'M4 4h8l8 8-8 8-8-8z',
};
export function icon(name, className = '') {
  const svg = document.createElementNS(SVG, 'svg'), path = document.createElementNS(SVG, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon ' + className);
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// Words and numbers.
export const count = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
/** The project's own steps around a merge, for the question before it; false when there are none. */
export const mergeSteps = ({ before = [], after = [] }) => (before.length + after.length > 0) && [before.length && 'Before it: ' + before.join(', ') + '.', after.length && 'After it: ' + after.join(', ') + '.'].filter(Boolean).join(' ');
export function ago(iso) {
  const total = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)) || 0, minutes = Math.floor(total / 60), hours = Math.floor(minutes / 60);
  return total < 60 ? total + 's' : minutes < 60 ? minutes + 'm' : hours < 48 ? hours + 'h ' + (minutes % 60) + 'm' : Math.floor(hours / 24) + ' days';
}
/** A time in this browser's zone, with the day when that is not today. */
export function clock(at) {
  const time = new Date(at);
  return time.toLocaleString(undefined, { ...(time.toDateString() !== new Date().toDateString() && { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' });
}
export const agentName = (id) => (app.today.agents.find((one) => one.id === id) || { name: id }).name;

// The parts screens are built from.
export const button = (label, onclick, props) => el('button', { type: 'button', onclick, ...props }, label);
export const go = (label, route, props) => el('a', { href: '#/' + route, className: 'button', ...props }, label);
export const link = (label, route, props) => el('a', { href: '#/' + route, ...props }, label);
export const bar = (...children) => el('div', { className: 'bar' }, ...children);
export const text = (value, className = '') => el('p', { className: 'text ' + className }, value);
export const dim = (...children) => el('p', { className: 'dim small' }, ...children);
/** tone: '', 'info', 'warn', 'bad', 'good', or a status as in `stand` */
export const tag = (label, tone = '', mark) => el('span', { className: 'tag ' + (tone && 's-' + tone) }, mark && icon(mark), label);
/** Why a run has not started: another one works on the same file. */
export const waitText = ({ waits }) => waits.id + ' is changing ' + waits.path + ' too. This starts by itself when ' + waits.id + ' ends.';
/** A run held by a usage limit: when it goes on by itself, in this device's time. */
export const heldText = ({ provider, limit }) => agentName(provider) + ' is out of usage. This goes on by itself ' + (limit.resetsAt * 1000 > Date.now() ? 'at ' + new Date(limit.resetsAt * 1000).toLocaleString(undefined, { ...(limit.resetsAt * 1000 - Date.now() > 72e6 && { weekday: 'short' }), hour: '2-digit', minute: '2-digit' }) : 'in a moment') + '.';
const APPROVE = { plan: 'Approve a plan', design: 'Approve a design', build: 'Review a build' };
const LIVE = { plan: 'Planning', design: 'Drawing', build: 'Building' };
/** Where a ticket stands: the words, the status that colours its chip, and the picture. */
export function stand(row) {
  const { mode, group } = row, needs = row.needs?.kind ?? row.needs, halt = row.stopped?.kind ?? row.stopped;
  if (row.live && row.waitsFor) return ['Waits for ' + row.waitsFor, 'wait', 'clock'];
  if (row.live && row.heldUntil) return ['Out of usage', 'limit', 'clock'];
  if (row.live && row.queued) return [row.waitingOn.length ? 'Queued after ' + row.waitingOn.slice(0, 2).join(', ') : 'Queued', 'wait', 'clock'];
  if (row.live) return [row.checking ? 'Running checks' : LIVE[mode], 'work', mode];
  if (needs === 'approve') return [APPROVE[mode], 'approve', mode === 'build' ? 'review' : mode];
  if (needs === 'merge') return ['Ready to merge', 'merge', 'merge'];
  if (needs) return row.plan || row.planText ? ['Approve the approach', 'approve', 'plan'] : ['Answer a question', 'ask', 'ask'];
  if (halt) return halt === 'limit' ? ['Out of usage', 'limit', 'clock'] : halt === 'answered' ? ['Ready to go on', 'start', 'runs'] : ['Stopped', 'error', 'stop'];
  if (row.loose) return ['Tickets not made', 'limit', 'clock'];
  if (group === 'finished') return ['Finished', 'merge', 'check'];
  if (group === 'against') return ['Decided against', 'wait', 'bad'];
  if (row.draft) return ['Draft to read', 'draft', 'draft'];
  if (group === 'later') return ['Later', 'wait', 'clock'];
  if (row.waitingOn.length) return ['Waits for ' + row.waitingOn.slice(0, 2).join(', ') + (row.waitingOn.length > 2 ? ' and ' + (row.waitingOn.length - 2) + ' more' : ''), 'wait', 'clock'];
  return row.noDesign || row.missingDesigns?.length ? ['Needs its design', 'wait', 'design'] : ['Ready to start', 'start', 'runs'];
}
/**
 * What of these tickets can be built together: `now`, `then` by themselves as soon as the ones they wait for are
 * finished, and `left` for those that cannot.
 */
export function together(rows) {
  const starts = (row) => row.can.includes('run') || (app.today.readOnly && ['next', 'later'].includes(row.group) && !row.draft && !row.waitingOn.length && !row.noDesign);
  const now = rows.filter(starts);
  const then = [];
  for (let found = true; found;) {
    const ids = new Set([...now, ...then].map((row) => row.id));
    found = rows.find((row) => !ids.has(row.id) && row.can.includes('queue') && row.waitingOn.every((id) => ids.has(id)));
    if (found) then.push(found);
  }
  return { now, then, left: rows.filter((row) => !now.includes(row) && !then.includes(row)) };
}
export const chip = (row) => tag(...stand(row));
/** The kind of ticket, as words and a picture. A project names its own types, so one not known here is plain. */
export function typeTag({ type, mode }) {
  const name = mode && mode !== 'build' ? mode : type;
  if (!name) return null;
  const known = ['feature', 'bug', 'chore', 'design', 'plan'].includes(name) ? name : 'other';
  return el('span', { className: 'type y-' + known }, icon(known), name[0].toUpperCase() + name.slice(1));
}
/** How many open tickets wait for the person, and how many there are, from the factory line. */
export function tally(line) {
  const yours = Object.values(line?.yours || {}).reduce((sum, n) => sum + n, 0);
  return { yours, open: line ? yours + line.waiting + line.start + line.building : 0 };
}
export const card = (...children) => el('div', { className: 'card' }, ...children);
/** Fields as rows: where there is room, the words stand left and what is set stands right. */
export const fields = (...children) => el('div', { className: 'card fields' }, ...children);
/** A titled part of a screen. Nothing at all when it has no content. */
export function part(title, ...children) {
  const found = children.flat(4).filter(Boolean);
  return found.length ? el('section', null, title && el('h2', null, title), ...found) : null;
}
/** Rows in one box, each a node or a list of nodes. */
export const list = (rows) => el('ul', { className: 'list' }, rows.filter(Boolean).map((row) => el('li', null, row)));
/** A row that opens another screen. */
export const openRow = (title, below, route, props) => el('a', { className: 'open', href: '#/' + route, ...props }, el('span', { className: 'grow' }, el('strong', null, title), below && el('span', { className: 'dim small' }, below)), icon('next'));
export const checked = (done, ...children) => el('div', { className: 'checked ' + (done ? 'good' : 'dim') }, icon(done ? 'check' : 'open'), el('span', null, el('span', { className: 'hide' }, done ? 'Done: ' : 'Open: '), ...children));
export const meter = (value, tone = '', aria = '') => el('progress', { max: 100, value, className: tone, aria });
export const back = (label, route) => el('a', { className: 'back', href: '#/' + route }, icon('back'), label);

const STEPS = { plan: ['Written', 'Planning', 'Your approval', 'Finished'], design: ['Written', 'Drawing', 'Your approval', 'Finished'], build: ['Written', 'Building', 'Your review', 'Released'] };
/** Where a ticket is on its way. `words` say more than the step's name. */
export function track(step, tone = 'info', words, mode = 'build') {
  // The checks belong to the work.
  const at4 = step > 2 ? step - 1 : step, names = STEPS[mode];
  return el('div', { className: 'track ' + tone }, el('div', { className: 'steps', ariaHidden: 'true' }, names.map((name, at) => el('span', { className: (at < at4 ? 'on' : '') + (at === at4 - 1 ? ' now' : '') }, name))),
    el('p', null, el('span', { className: 'hide' }, 'Step ' + at4 + ' of 4: '), words || names[at4 - 1]));
}
/** How far a running gate is. The share is an estimate, from the time each check took in earlier runs. */
export function checking({ step, index, of, usual, startedAt }) {
  const spent = (Date.now() - new Date(startedAt)) / 1000;
  const share = usual ? Math.min(99, Math.round(100 * (usual.before + Math.min(spent, usual.step * 0.95)) / usual.all)) : Math.round(100 * (index - 1) / of);
  const left = usual ? Math.max(0, usual.all - usual.before - spent) : null;
  const rest = left === null ? '' : spent > usual.step * 1.5 + 5 ? ', longer than usual' : left < 60 ? ', less than a minute left' : ', about ' + count(Math.round(left / 60), 'minute') + ' left';
  return { share, words: 'Check ' + index + ' of ' + of + ': ' + step + rest };
}
/** The progress of a gate, which moves by itself between two looks at the server. */
export function checkMeter(gate) {
  const node = el('div', { className: 'gate', data: { gate: JSON.stringify(gate) } }, el('p', null), meter(0, '', 'Checks done'));
  moveGate(node);
  return node;
}
function moveGate(node) {
  const { share, words } = checking(JSON.parse(node.dataset.gate));
  node.children[0].textContent = words;
  node.children[1].value = share;
}

/**
 * A labelled field. `key` keeps what is typed when the screen is redrawn. `options` ([value, label] or a word) makes a
 * menu, `type: 'textarea'` a box, `type: 'checkbox'` a switch with its hint beside it. `unit` stands behind a number.
 */
export function field({ key, label, value = '', type = 'text', options, hint, unit, rows = 4, ...rest }) {
  const props = { key, name: key, ...rest };
  if (type === 'checkbox') return el('label', { className: 'switch' }, el('span', { className: 'grow' }, el('strong', null, label), hint && el('span', { className: 'dim small' }, hint)), el('input', { type, role: 'switch', className: 'toggle', checked: Boolean(value), ...props }));
  const input = options ? el('select', props, options.map((one) => { const [id, shown] = Array.isArray(one) ? one : [one, one]; return el('option', { value: id }, shown); }))
    : type === 'textarea' ? el('textarea', { rows, ...props }) : el('input', { type, ...props });
  input.value = said.get(key) ?? value;
  return el('label', null, el('strong', null, label, unit && el('span', { className: 'hide' }, ' (' + unit + ')')), unit ? el('span', { className: 'unit' }, input, el('span', { className: 'dim small', ariaHidden: 'true' }, unit)) : input, hint && el('span', { className: 'dim small' }, hint));
}
/** One of a few, all in view: options are [value, label, hint]. */
export const choices = ({ key, label, value, options, onchange }) => el('fieldset', null, el('legend', null, label), list(options.map(([id, shown, hint]) =>
  el('label', { className: 'switch' }, el('input', { type: 'radio', name: key, key: key + ':' + id, value: id, checked: id === value, onchange: () => onchange(id) }), el('span', { className: 'grow' }, el('strong', null, shown), hint && el('span', { className: 'dim small' }, hint))))));
/** What stands in a field of the screen or the open dialog now. */
export const valueOf = (key) => { const node = [...document.querySelectorAll('[data-key]')].find((one) => one.dataset.key === key); return node ? (node.type === 'checkbox' ? node.checked : node.value.trim()) : ''; };
export const lines = (value) => value.split('\n').map((line) => line.trim().replace(/^[-*]\s+(\[[ xX]\]\s+)?/, '')).filter(Boolean);

let toastTimer;
export function toast(message, ...extra) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(message, ...extra);
  if ($('toast').matches(':popover-open')) $('toast').hidePopover();
  $('toast').showPopover(); // Above an open dialog.
  toastTimer = setTimeout(() => $('toast').hidePopover(), 6000);
}

/**
 * Asks before something, or for a few words. `fields` are given to `field`; `submit` gets their values by key and may
 * throw, and the dialog then stays open and says why.
 */
export function ask({ title, note, fields = [], label, danger = false, final = false, submit }) {
  const problem = el('p', { className: 'bad text', role: 'alert', hidden: true });
  const yes = el('button', { type: 'submit', className: danger ? 'danger' : final ? 'yes' : 'primary' }, label);
  const form = el('form', { onsubmit: async (event) => {
    event.preventDefault();
    yes.disabled = true;
    problem.hidden = true;
    try {
      await submit(Object.fromEntries(fields.map(({ key }) => { const node = form.elements.namedItem(key); return [key, node.type === 'checkbox' ? node.checked : node.value.trim()]; })));
      $('dialog').close();
    } catch (error) {
      problem.textContent = error.message;
      problem.hidden = false;
    }
    yes.disabled = false;
  } }, el('h2', { id: 'dialog-title' }, title), typeof note === 'string' ? text(note) : note, fields.map(field), problem, el('div', { className: 'bar end' }, button('Cancel', () => $('dialog').close()), yes));
  $('dialog').replaceChildren(form);
  if (!$('dialog').open) $('dialog').showModal();
}

// The key comes after the # of the printed address. Keep it for later visits, and out of the address bar.
let key = null;
// Behind a proxy the name is this board's alone, and a phone closes tabs by itself, so there it is kept for good. On
// this computer another program may get the port next, and must not find it.
const local = ['127.0.0.1', 'localhost'].includes(location.hostname);
const store = () => local ? sessionStorage : localStorage;
const keep = { get: (name) => { try { return JSON.parse(store().getItem(name)); } catch { return null; } }, set: (name, value) => { try { if (value === null) store().removeItem(name); else store().setItem(name, JSON.stringify(value)); } catch { /* Kept until the page closes. */ } } };
const keyIn = (value) => /^(?:.*#key=)?([\w-]{20,})$/.exec(value.trim());
function useKey(value) {
  key = value;
  try { store().setItem('factory-key', key); } catch { /* Kept until the page closes. */ }
}

/** What is known of the project. `today` is the first screen's data and the project's settings; `rows` the ticket list. */
export const app = { today: null, rows: null, online: true, busy: false, savedAt: null };
export const canAct = () => Boolean(app.today) && !app.today.readOnly && Boolean(key) && app.online;
export const can = (ticket, action) => canAct() && ticket.can.includes(action);

export class Offline extends Error {}
/** Reads JSON. Throws `Offline` when the server cannot be reached, or what the server said is wrong. */
export async function read(path, { have, signal } = {}) {
  let response;
  try {
    response = await fetch(path, { headers: { ...(key && { 'X-Factory-Key': key }), ...(have && { 'X-Factory-Have': have }) }, signal: signal || AbortSignal.timeout(30000) });
  } catch { throw new Offline('There is no connection to the board.'); }
  if (response.status === 204) return { same: true };
  const type = response.headers.get('Content-Type') || '';
  // A proxy that is up while the board is down answers with a page of its own.
  if (response.status >= 502 || !type.includes('json')) {
    if (response.ok && path.startsWith('/files/')) return { data: await response.text() };
    throw new Offline('The board does not answer.');
  }
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
  return { data, mark: response.headers.get('X-Factory-State') };
}
/** A file or a diff, as text. */
export const readFile = async (path) => (await read(path)).data;

/** Sends one change and looks again. Returns the answer, or throws with what to tell the person. */
export async function send(body, { quiet = false } = {}) {
  let response, answer;
  app.busy = true;
  redraw();
  try {
    response = await fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Factory-Key': key || '' }, body: JSON.stringify(body) });
    answer = await response.json();
  } catch {
    throw new Offline('The board did not answer. Nothing may have changed.');
  } finally {
    app.busy = false;
    redraw();
  }
  if (!response.ok) throw new Error(answer.error);
  if (!quiet) toast(answer.message);
  await poll();
  return answer;
}
/** For a plain button: a failure is shown in the toast. `then` gets the answer. */
export const act = (body, then) => async () => {
  try {
    const answer = await send(typeof body === 'function' ? body() : body);
    if (then) then(answer);
  } catch (error) { toast(error.message); }
};

/** Words for a ticket that could not be sent wait here, and go when the board can be reached. */
export const outbox = () => keep.get('factory-outbox') || [];
export const unsend = (id) => { keep.set('factory-outbox', outbox().filter((one) => one.id !== id)); redraw(); };
/** Builds a ticket on after a person has dealt with it. Returns why that could not start, or nothing. */
export async function goOn(id, keep) {
  try { await send({ action: 'run', ids: [id], parallel: 1, ...(keep && { keep }) }, { quiet: true }); } catch (error) { return error.message; }
}
/**
 * Sends an answer or asked-for changes, now or when there is a connection. True when it was sent. With `start`, words
 * that have to wait also build the ticket on once they are sent.
 */
export async function sendWords(action, id, value, { start = false, quiet = false, keep: kept = false } = {}) {
  try {
    if (!app.online) throw new Offline();
    await send({ action, id, text: value }, { quiet });
    return true;
  } catch (error) {
    if (!(error instanceof Offline)) throw error;
    keep.set('factory-outbox', [...outbox().filter((one) => one.id !== id), { action, id, text: value, ...(start && { start }), ...(kept && { keep: true }) }]);
    redraw();
    return false;
  }
}
let emptying = false;
async function emptyOutbox() {
  if (emptying || !canAct()) return;
  emptying = true;
  for (const one of outbox()) {
    if (one.problem) continue;
    try {
      const response = await fetch('/api/action', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Factory-Key': key }, body: JSON.stringify({ action: one.action, id: one.id, text: one.text }) });
      const answer = await response.json();
      if (response.ok) {
        unsend(one.id);
        toast(answer.message);
        const problem = one.start && await goOn(one.id, one.keep);
        if (problem) toast(problem);
      }
      // Not thrown away: they are a person's words.
      else keep.set('factory-outbox', outbox().map((other) => (other.id === one.id ? { ...other, problem: answer.error } : other)));
    } catch { break; }
  }
  emptying = false;
}

// Drawing. A part is redrawn only when its data changed, and what is typed, the focus and the caret stay.
const drawn = {}, memory = {};
/** What a screen remembers while the page is open, such as what is selected. Change it, then `redraw()`. */
export const remember = (name, first) => (memory[name] ??= first);
const editable = (node) => /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName) && node.dataset.key;
const dirty = new Set();
/** An answer being written outlives a look at something else. */
const said = new Map();
addEventListener('input', ({ target }) => {
  if (!editable(target)) return;
  dirty.add(target.dataset.key);
  if (/^(answer|say):/.test(target.dataset.key)) said.set(target.dataset.key, target.value);
}, true);
/** Forget what was typed in these fields, once it is sent. */
export const clear = (...keys) => { for (const name of keys) { dirty.delete(name); said.delete(name); } drawn.screen = drawn.foot = ''; };
function draw(id, data, render) {
  const next = JSON.stringify(data);
  if (drawn[id] === next) return;
  drawn[id] = next;
  const box = $(id), active = document.activeElement, name = box.contains(active) && active.dataset.key;
  const caret = name && /^(textarea|text|search)$/.test(active.type) ? [active.selectionStart, active.selectionEnd] : null;
  const typed = new Map([...box.querySelectorAll('[data-key]')].filter((node) => editable(node) && node.type !== 'radio' && dirty.has(node.dataset.key)).map((node) => [node.dataset.key, node.type === 'checkbox' ? node.checked : node.value]));
  const scrolled = [...box.querySelectorAll('[data-scroll]')].map((node) => [node.dataset.scroll, node.scrollTop, node.scrollHeight - node.scrollTop - node.clientHeight < 60]);
  const open = new Set([...box.querySelectorAll('details[open][data-key]')].map((node) => node.dataset.key));
  box.replaceChildren(...[render()].flat(4).filter(Boolean));
  for (const node of box.querySelectorAll('[data-key]')) {
    const own = node.dataset.key;
    if (typed.has(own) && editable(node)) { if (node.type === 'checkbox') node.checked = typed.get(own); else node.value = typed.get(own); }
    if (node.tagName === 'DETAILS' && open.has(own)) node.open = true;
    if (own === name) { node.focus({ preventScroll: true }); if (caret) node.setSelectionRange(...caret); }
  }
  for (const [own, top, atEnd] of scrolled) { const node = [...box.querySelectorAll('[data-scroll]')].find((one) => one.dataset.scroll === own); if (node) node.scrollTop = atEnd ? node.scrollHeight : top; }
}

let all, screens, current = { name: '', params: {}, module: null, data: null, problem: null };
/** `#/ticket/T-001?file=2` is the screen `ticket`, with `{ id: 'T-001', file: '2' }`. */
function address() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, ...rest] = path.split('/').map(decodeURIComponent);
  return { name: Object.hasOwn(screens, name) ? name : 'today', params: { ...Object.fromEntries(new URLSearchParams(query)), ...(rest.length && { id: rest.join('/') }) } };
}
/** The simple view is for someone who does not program. Which one is a choice of this device. */
const MODE = 'factory-view';
let mode = 'detailed';
export const isSimple = () => mode === 'simple';
function setMode(next) {
  mode = next;
  try { localStorage.setItem(MODE, mode); } catch { /* Kept until the page closes. */ }
  showMode();
  menu();
  // What both views have stays open, such as a ticket.
  if (Object.hasOwn(screens, current.name)) route(); else navigate('today');
}
function showMode() {
  screens = all[mode];
  document.body.classList.toggle('simple', isSimple());
  $('new').textContent = isSimple() ? 'Ask for something' : 'New ticket';
  $('mode').replaceChildren(...[['simple', 'Simple'], ['detailed', 'Detailed']].map(([id, label]) => button(label, () => { if (mode !== id) { setMode(id); $('mode').querySelector('[aria-pressed=true]').focus(); } }, { ariaPressed: String(mode === id) })));
}
export const navigate = (route, { replace = false } = {}) => { if (replace) location.replace('#/' + route); else location.hash = '#/' + route; };

const MENU = [['today', 'Today'], ['tickets', 'Tickets'], ['new', 'New'], ['runs', 'Runs'], ['project', 'Project']];
const SIMPLE = [['today', 'Home'], ['tickets', 'All work'], ['new', 'Ask']];
/** Shown where there is room for a menu at the side. */
const MORE = [['cost', 'Cost'], ['settings', 'Settings'], ['actions', 'All actions']];
function menu() {
  // The simple view has its name at the foot of a wide screen, where there is no menu at the side.
  if ($('made').textContent !== $('version').textContent) {
    $('made').replaceChildren(...[...$('version').childNodes].map((node) => node.cloneNode(true)));
    $('made').querySelector('[id]')?.removeAttribute('id');
  }
  const { counts } = app.today || {}, { yours, open } = tally(app.today?.line), badge = counts && (isSimple() ? { today: asks(app.today).length } : { today: yours, tickets: open, runs: counts.building });
  const at = current.module?.tab || current.name;
  draw('nav', [mode, at, badge], () => (isSimple() ? SIMPLE : [...MENU, ...MORE]).map(([name, label]) => el('a', { href: '#/' + name, key: 'nav:' + name, className: 'to-' + name + (MORE.some(([one]) => one === name) ? ' wide' : ''), ariaCurrent: name === at || (name === 'project' && MORE.some(([one]) => one === at)) && !matchMedia('(min-width: 900px)').matches ? 'page' : null },
    ICONS[name] && icon(name), label, badge?.[name] ? el('span', { className: 'count' }, String(badge[name])) : '')));
}
function about() {
  const { today } = app;
  // While it updates, the board is away for a moment, and the banner says so.
  const updating = app.today?.update?.state === 'installing' && Date.now() - app.savedAt < 10 * 60000;
  $('offline').hidden = app.online || updating;
  $('offline').textContent = app.online ? '' : 'No connection. ' + (app.savedAt ? 'This is from ' + clock(app.savedAt) + '. ' : '') + 'Trying again by itself.';
  if (!today) return;
  $('project').textContent = today.project;
  $('number').textContent = today.factory;
  document.title = (current.module?.title ? current.module.title + ', ' : '') + today.project;
  firstVersion ||= today.factory;
  const { words, press } = updateNews(today, firstVersion, isSimple());
  $('update').hidden = !words;
  draw('update', [mode, words, press, canAct()], () => [words, {
    reload: () => button('Reload', () => location.reload()),
    restart: () => canAct() && button('Restart the board', askRestart),
    update: () => canAct() && button('Update', askUpdate),
    // The reason is on the Project screen, which the simple view does not have.
    failed: () => (isSimple() ? canAct() && button('Try again', askUpdate) : go('See why', 'project')),
  }[press]?.()]);
}
let firstVersion = '';
/** Both homes show a list beside what is open, or on a phone the list alone. */
const wideScreen = matchMedia('(min-width: 900px)');
export const isWide = () => wideScreen.matches;
export const askRestart = () => ask({
  title: 'Restart the board?', label: 'Restart the board', note: 'It closes and starts again with the factory that is installed. That takes a few seconds, and this page finds it by itself.',
  submit: () => send({ action: 'restart' }),
});
/** Installs the newer factory that the page has just named. */
export function askUpdate() {
  const version = app.today.update.latest;
  ask({
    title: 'Update to factory ' + version + '?', label: 'Update', note: 'It is installed, and the board closes and starts again with it. This page shows how long that still takes, and loads again by itself. Nothing can be built meanwhile.',
    submit: () => send({ action: 'update', version }),
  });
}

export function redraw() {
  about();
  menu();
  if (!app.today || !current.module) return;
  const { module, params, data, problem } = current;
  let shown;
  const make = () => (shown ??= module.needsRows && !app.rows && !problem ? waiting(module.title)
    : problem ? { body: [el('h1', null, module.title || 'Board'), el('div', { className: 'banner bad' }, problem), button('Try again', () => loadScreen())] }
    : module.load && data === null ? waiting(module.title)
    : module.render({ today: app.today, rows: app.rows, data, params }));
  // A screen with something playing or open in it names what it is drawn from, so that nothing else starts it over.
  const inputs = [mode, wideScreen.matches, current.name, params, module.needsRows ? rowsMark : '', data, problem, module.watch ? module.watch(app.today, params) : [app.today, app.busy], app.online, memory, outbox()];
  draw('screen', inputs, () => { const made = make(); return made.body || made; });
  draw('foot', inputs, () => make().foot || []);
  $('foot').hidden = !$('foot').children.length;
}
const waiting = (title) => ({ body: [el('h1', null, title || 'Loading'), el('div', { className: 'card blank', ariaHidden: 'true' }, el('i'), el('i'), el('i')), el('p', { className: 'hide', role: 'status' }, 'Loading')] });

// Answers can come in another order than they were asked for. `late(turn)` is true for one older than what is shown.
const inTurn = () => { let asked = 0, shown = 0; return { ask: () => ++asked, late: (turn) => turn < shown || !(shown = turn) }; };
const rowTurns = inTurn(), screenTurns = inTurn(), pollTurns = inTurn();

let rowsMark = '';
async function loadRows() {
  const turn = rowTurns.ask(), have = rowsMark;
  const { data } = await read('/api/tickets' + (have ? '?have=' + have : ''));
  if (rowTurns.late(turn)) return;
  // Only what changed since a list that is no longer the one here.
  if (!data.all && have !== rowsMark) return loadRows();
  if (data.all) app.rows = new Map(data.rows.map((one) => [one.id, one]));
  else {
    for (const id of data.gone) app.rows.delete(id);
    for (const one of data.rows) app.rows.set(one.id, one);
  }
  rowsMark = data.mark;
}
/** The screen's own data. `Offline` leaves what is on it. */
async function loadScreen() {
  const mine = current, turn = screenTurns.ask();
  try {
    if (mine.module.needsRows) await loadRows();
    const data = mine.module.load ? await mine.module.load(mine.params) : null;
    if (mine !== current || screenTurns.late(turn)) return;
    Object.assign(mine, { data, problem: null });
  } catch (error) {
    if (mine !== current || screenTurns.late(turn)) return;
    if (mine.data === null || !(error instanceof Offline)) mine.problem = error.message;
  }
  redraw();
}
/** Load the screen's own data again, after something changed it. */
export const reload = () => loadScreen();

const places = {};
async function route() {
  if (location.hash.startsWith('#key=')) return takeKey();
  const { name, params } = address(), was = current;
  if (was.name) places[was.name + JSON.stringify(was.params)] = scrollY;
  current = { name, params, module: null, data: null, problem: null };
  const mine = current;
  if ($('dialog').open) $('dialog').close();
  let module;
  try { module = await screens[name](); } catch {
    if (mine === current) $('screen').replaceChildren(el('h1', null, 'This screen could not be loaded'), text('Check the connection. After an update of the board, the page has to be loaded again.'), button('Reload', () => location.reload(), { className: 'primary' }));
    drawn.screen = '';
    return;
  }
  if (mine !== current) return;
  current.module = module;
  dirty.clear();
  redraw();
  // Another choice in the same list, beside it: the list stays where it is.
  const beside = was.name === name && name === 'today' && isWide();
  if (was.name && !beside) {
    scrollTo(0, places[name + JSON.stringify(params)] || 0);
    $('main').focus({ preventScroll: true });
  }
  if (app.today && (module.load || module.needsRows)) await loadScreen();
}

let timer, mark, pause = 3000;
async function poll() {
  clearTimeout(timer);
  if (document.hidden) return;
  const started = Date.now(), turn = pollTurns.ask(), have = app.today && mark;
  try {
    const { same, data, mark: now } = await read('/api/today', { have });
    if (pollTurns.late(turn)) return;
    // The same as something that is no longer what is here.
    if (same && have !== mark) return poll();
    const first = !mark;
    app.online = true;
    if (!same) {
      app.today = data;
      mark = now;
      keep.set('factory-today', { at: Date.now(), data });
    }
    app.savedAt = Date.now();
    $('notice').hidden = true;
    if (first && loadedAgain()) return;
    if (newPage()) return;
    if (first) install();
    const { module } = current;
    if (module && (module.live || (!same && (module.needsRows || module.load)) || (first && (module.needsRows || module.load)))) await loadScreen();
    emptyOutbox();
  } catch (error) {
    if (pollTurns.late(turn)) return;
    if (error.status === 401) { keep.set('factory-today', null); return signIn(); }
    if (error instanceof Offline) app.online = false;
    else { $('notice').textContent = error.message; $('notice').hidden = false; }
  }
  redraw();
  // On a slow network, asking less leaves room for what the person opens.
  const took = Date.now() - started;
  pause = navigator.connection?.saveData ? 15000 : Math.min(15000, Math.max(3000, took * 4));
  clearTimeout(timer);
  timer = setTimeout(poll, pause);
}

const appName = () => document.querySelector('meta[name=apple-mobile-web-app-title]');
/**
 * A phone names an installed app after the page as it was sent, and the first one is sent before the server knows that
 * this browser has the key. True when the page was loaded again for its name: once, and only if the key is kept.
 */
function loadedAgain() {
  try {
    if (appName().content === app.today.project) { sessionStorage.removeItem('factory-named'); return false; }
    if (store().getItem('factory-key') !== key || sessionStorage.getItem('factory-named')) return false;
    sessionStorage.setItem('factory-named', 'yes');
  } catch { return false; }
  location.reload();
  return true;
}
/** Whether something typed would be lost, such as an answer or a form that is open. */
const writing = () => $('dialog').open || app.busy || [...said.values()].some((words) => words.trim())
  || [...document.querySelectorAll('textarea, input:not([type=search], [type=checkbox], [type=radio])')].some((node) => dirty.has(node.dataset.key) && node.value.trim());
/** After an update the page is loaded again by itself, once: should the old one come back, there is a button. */
function newPage() {
  const { factory } = app.today;
  firstVersion ||= factory;
  if (firstVersion === factory || writing()) return false;
  try {
    if (sessionStorage.getItem('factory-loaded') === factory) return false;
    sessionStorage.setItem('factory-loaded', factory);
  } catch { return false; }
  location.reload();
  return true;
}
/** Only for a board that is served to other devices, and once the page has its name: the worker keeps the page. */
function install() {
  if (location.protocol === 'https:' && navigator.serviceWorker) navigator.serviceWorker.register('/worker.js').catch(() => {});
}

/** The way in on a device where the full address was not opened, such as a home screen app with storage of its own. */
function signIn() {
  if ($('dialog').open) return;
  $('screen').replaceChildren(el('h1', null, 'Open the board'), text('This board needs its key.'), el('p', null, button('Enter the key', signIn, { className: 'primary' })));
  drawn.screen = '';
  ask({
    title: 'Open the board', label: 'Open',
    note: 'Paste the address that the ui command printed on your server, or only the part after #key=.',
    fields: [{ key: 'key', label: 'Address or key', type: 'password', required: true, autocomplete: 'current-password' }],
    submit: async (values) => {
      const found = keyIn(values.key), old = key;
      if (!found) throw new Error('That holds no key. It is the long text after #key= in the printed address.');
      key = found[1];
      try { await read('/api/today'); } catch (error) { key = old; throw error; }
      useKey(found[1]);
      poll();
    },
  });
}
function takeKey() {
  const found = keyIn(location.hash);
  if (found) useKey(found[1]);
  history.replaceState(null, '', location.pathname + '#/today');
  mark = undefined;
  route();
  poll();
}

export function start(views) {
  wideScreen.addEventListener('change', () => redraw());
  all = views;
  try { if (localStorage.getItem(MODE) === 'simple') mode = 'simple'; } catch { /* Asked again each time, then. */ }
  showMode();
  try { key = store().getItem('factory-key'); } catch { /* Asked for again, then. */ }
  // What was known at the last visit, at once; the server's answer replaces it.
  const saved = key && keep.get('factory-today');
  if (saved) { app.today = { kept: [], ...saved.data }; app.savedAt = saved.at; }
  addEventListener('hashchange', route);
  document.addEventListener('visibilitychange', poll);
  addEventListener('online', poll);
  setInterval(() => {
    for (const node of document.querySelectorAll('[data-since]')) node.textContent = ago(node.dataset.since);
    for (const node of document.querySelectorAll('[data-gate]')) moveGate(node);
    // The time left goes on while the board is away.
    if (app.today?.update?.state === 'installing') about();
  }, 1000);
  document.addEventListener('keydown', (event) => {
    if (isSimple() || event.key !== '/' || event.metaKey || event.ctrlKey || editable(event.target) || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) || $('dialog').open) return;
    event.preventDefault();
    navigate('actions');
  });
  if (location.hash.startsWith('#key=')) return takeKey();
  route();
  poll();
}
