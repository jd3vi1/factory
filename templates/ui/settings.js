/** The settings of factory.config.json that change often. One Save sends only what was changed. */
import { act, ask, bar, button, canAct, card, clear, dim, el, field, part, read, redraw, reload, remember, send, text, toast } from './core.js';

export const title = 'Settings';
export const tab = 'settings';
export const load = async () => (await read('/api/settings')).data;

/** What was typed and differs, kept here so that typing does not redraw. `base` is the version it was typed over. */
const edits = new Map();
let base = null, shownFields = [];
const state = () => remember('settings', { note: null });
const idOf = (key) => 'set:' + key;

const initial = ({ type, value }) => type === 'switch' ? value === true : type === 'list' ? (value || []).join('\n') : value === null ? '' : String(value);
const summary = () => edits.size ? edits.size + (edits.size === 1 ? ' setting changed' : ' settings changed') : 'No changes';

/** What the server takes for a field: null puts the default back. */
function wanted({ type }, typed) {
  if (type === 'switch') return typed;
  const value = String(typed).trim();
  if (type === 'list') { const items = value.split(/[\n,]+/).map((one) => one.trim()).filter(Boolean); return items.length ? items : null; }
  if (value === '') return null;
  return type === 'number' ? Number(value) : value;
}

function control(spec, version) {
  const { key, label, hint, type, unit, options } = spec;
  const change = ({ target }) => {
    const typed = type === 'switch' ? target.checked : target.value;
    base ??= version;
    if (typed === initial(spec)) edits.delete(key); else edits.set(key, typed);
    if (!edits.size) base = null;
    const line = document.querySelector('[data-key="changed"]');
    if (line) line.textContent = summary();
  };
  const value = edits.has(key) ? edits.get(key) : initial(spec);
  const props = { key: idOf(key), label: unit ? label + ' (' + unit + ')' : label, value, oninput: change, onchange: change, disabled: !canAct() };
  const choices = options && type === 'list' ? ' Known: ' + options.map(([id]) => id).join(', ') + '.' : '';
  props.hint = (hint || '') + choices;
  if (type === 'switch') return field({ ...props, type: 'checkbox' });
  if (type === 'choice') return field({ ...props, options: options.some(([id]) => id === value) ? options : [...options, [value, value || 'Not set']] });
  if (type === 'number') return field({ ...props, type: 'number', min: 0, step: 'any', inputMode: 'decimal' });
  const long = type === 'commands' || type === 'list';
  return field({ ...props, type: long ? 'textarea' : 'text', ...long && { rows: Math.max(2, String(value).split('\n').length + 1) }, spellcheck: false, autocapitalize: 'off' });
}

async function sendChanges(data) {
  const changes = Object.fromEntries(shownFields.filter(({ key }) => edits.has(key)).map((spec) => [spec.key, wanted(spec, edits.get(spec.key))]));
  const answer = await send({ action: 'settings', version: base ?? data.version, changes }, { quiet: true });
  toast(answer.message);
  forget();
  state().note = { words: answer.message, bad: answer.committed === false };
  await reload();
}
function forget() {
  edits.clear();
  base = null;
  clear(...shownFields.map(({ key }) => idOf(key)));
}

function save(data) {
  if (!edits.size) return toast('Nothing has been changed.');
  const risky = shownFields.filter(({ key, ask: words, askWhen }) => words && edits.has(key) && (askWhen === undefined || edits.get(key) === askWhen));
  if (!risky.length) return sendChanges(data).catch((error) => toast(error.message));
  ask({ title: 'Save these settings?', label: 'Save', note: el('div', { className: 'stack' }, risky.map(({ label, ask: words }) => el('p', null, el('strong', null, label + '. '), words))), submit: () => sendChanges(data) });
}

/** Fills the route fields; Save then asks, with what each one costs. */
function everything(data) {
  const routes = shownFields.filter(({ key }) => key.startsWith('agents.through.'));
  for (const spec of routes) {
    if (initial(spec) === 'opencode') edits.delete(spec.key);
    else edits.set(spec.key, 'opencode');
  }
  base = edits.size ? base ?? data.version : null;
  clear(...routes.map(({ key }) => idOf(key)));
  redraw();
}

export function render({ data }) {
  shownFields = data.groups.flatMap(({ fields }) => fields);
  const group = (name) => {
    const { fields } = data.groups.find((one) => one.title === name);
    const notices = name === 'Notices' && [dim(data.ntfy ? 'A notice address (ntfy) is set in the environment of this board.' : 'No notice address (ntfy) is set in the environment of this board.'),
      canAct() && (data.ntfy || fields.some(({ key, value }) => key === 'notify.run' && value)) && bar(button('Send a test notice', act({ action: 'notify' })))];
    const made = new Map(fields.map((spec) => [spec.key, control(spec, data.version)]));
    // Side by side, as they are read together.
    if (made.has('agents.limits.warnAt')) {
      made.set('agents.limits.warnAt', el('div', { className: 'pair' }, made.get('agents.limits.warnAt'), made.get('agents.limits.stopAt')));
      made.delete('agents.limits.stopAt');
    }
    const all = name === 'Agents' && canAct() && bar(button('Use OpenCode for everything', () => everything(data)));
    return part(name === 'Notices' ? 'Notices on your phone' : name, card([...made.values()], notices, all));
  };
  const { note } = state();
  const fixed = el('details', { key: 'fixed' }, el('summary', null, 'Changed in the file only'),
    el('div', { className: 'stack' }, text('These would break what exists, or are rarely needed. Edit ' + data.file + '.'),
      data.fixed.map(({ key, label }) => dim(el('strong', null, label + ': '), el('code', null, key)))));
  const body = [
    el('h1', null, 'Settings'),
    !canAct() && dim('This board is read-only or has no connection, so nothing can be changed here.'),
    note && el('div', { className: 'banner ' + (note.bad ? 'warn' : ''), role: 'status' }, note.words),
    el('div', { className: 'sides' },
      el('div', null, ['Agents', 'When a ticket is finished', 'Runs and budget', 'Project'].map(group)),
      el('div', null, ['Checks', 'Notices', 'Designs'].map(group), card(fixed))),
    dim('Saved to ' + data.file + '. Runs that are going keep the old settings.'),
  ];
  const foot = canAct() ? [
    el('p', { className: 'small', key: 'changed', role: 'status' }, summary()),
    button('Undo', () => { forget(); redraw(); }),
    button('Save', () => save(data), { className: 'primary' }),
  ] : [];
  return { body, foot };
}
