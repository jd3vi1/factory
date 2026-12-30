/**
 * A new ticket, three ways: an agent writes it up, you write it, or it is copied from GitHub. The same form changes a
 * ticket (`?edit=`), and `?redraft=` asks an agent to revise a draft.
 */
import { act, agentName, app, ask, back, bar, button, can, canAct, card, clear, count, dim, el, field, choices, icon, link, lines, list, navigate, read, redraw, remember, send, tag, toast, valueOf } from './core.js';

export const title = 'New ticket';
export const tab = 'new';

/** What was asked for the ticket being changed, once a visit: a newer copy must not slip under what is being typed. */
const pinned = new WeakMap();
const ticketAt = (id) => read('/api/ticket?id=' + encodeURIComponent(id)).then(({ data }) => data);

export async function load(params) {
  const id = params.edit || params.redraft;
  if (id) {
    if (!pinned.has(params)) pinned.set(params, await ticketAt(id));
    return { ticket: pinned.get(params) };
  }
  const newest = app.today.drafts.at(-1);
  const [{ data: commands }, draft] = await Promise.all([read('/api/commands'), newest ? ticketAt(newest.id) : null]);
  return { commands, draft };
}

const failed = (error) => toast(error.message);
/** Sends what starts a job, and goes to where it can be watched. */
const startJob = async (body, ...keys) => {
  const { job } = await send(body);
  clear(...keys);
  navigate('run/' + job);
};

/** Menus of every agent and model; the value is `agent/model`, empty for the usual one. */
const agentField = (key, label, today) => field({ key, label, options: [['', 'The usual one: ' + agentName(today.defaultAgent)],
  ...today.agents.flatMap((agent) => agent.models.map((model) => [agent.id + '/' + model, agent.name + ', ' + model]))] });
const picked = (key) => {
  const [agent, ...model] = valueOf(key).split('/');
  return agent ? { agent, model: model.join('/') } : {};
};

function withAgent(key, label, words, body, ...keys) {
  const who = picked(key).agent || app.today.defaultAgent;
  ask({ title: label + '?', label, note: agentName(who) + ' ' + words + ' This uses some of its allowance.', submit: () => startJob({ ...body, ...picked(key) }, ...keys) });
}

function describeTab({ today, params }) {
  const write = () => {
    const text = valueOf('new:text');
    if (!text) return toast('Say what you want first.');
    withAgent('new:who', 'Write the ticket', 'reads the project and writes a draft. Nothing is built until you accept it.',
      { action: 'draft', text, ...valueOf('new:depic') && { epic: valueOf('new:depic') }, ...valueOf('new:dtype') && { type: valueOf('new:dtype') } }, 'new:text');
  };
  return [
    field({ key: 'new:text', label: 'What do you want?', type: 'textarea', rows: 5, maxLength: 5000 }),
    agentField('new:who', 'Who writes it up', today),
    el('div', { className: 'pair' },
      field({ key: 'new:depic', label: 'Epic', value: params.epic || '', options: [['', 'Let the agent choose'], ...epics(today, params.epic)] }),
      field({ key: 'new:dtype', label: 'Type', options: [['', 'Let the agent choose'], ...today.types] })),
    canAct() && !today.problem && bar(button('Write the ticket', write, { className: 'primary', disabled: app.busy })),
    dim('The agent reads the project and fills in the details. You read the draft before anything is built.'),
  ];
}

function draftCard(ticket) {
  const { id } = ticket;
  return card(el('div', { className: 'bar' }, tag('Draft', 'draft', 'draft'), dim(id)), el('h2', null, link(ticket.title, 'ticket/' + id, { className: 'title' })),
    ticket.criteria.map(({ text }) => el('div', { className: 'checked good' }, icon('check'), el('span', null, text))),
    can(ticket, 'accept') && bar(button('Accept', act({ action: 'accept', id }), { className: 'primary', disabled: app.busy }), link('Change', 'new?redraft=' + id, { className: 'button' }),
      button('Accept and build now', act({ action: 'accept', id }, () => navigate('build?ids=' + id)), { className: 'quiet', disabled: app.busy })));
}

const epics = (today, more) => [...new Set([...today.epics, ...more ? [more] : []])];

/** The fields of a ticket, for a new one (`ticket` undefined) or a change. Returns them and the way to read them. */
function form({ today, params }, ticket, state) {
  const k = (name) => 'w:' + name + ':' + (ticket?.id || '');
  const known = epics(today, ticket?.epic || params.epic);
  const chosen = state.epic ?? ticket?.epic ?? params.epic ?? known[0] ?? '';
  const typing = !known.length || chosen === '';
  const waits = state.waits ?? ticket?.dependsOn ?? [];
  const open = (state.tickets || waits.map((id) => ({ id, title: '' }))).filter((one) => one.id !== ticket?.id);
  const loadOpen = async () => {
    if (state.tickets || state.asked) return;
    state.asked = true;
    try {
      const { data } = await read('/api/tickets');
      state.tickets = data.rows.filter((one) => waits.includes(one.id) || !['finished', 'against'].includes(one.group)).sort((x, y) => x.id.localeCompare(y.id));
    } catch (error) { state.asked = false; failed(error); }
    redraw();
  };
  const nodes = [
    field({ key: k('title'), label: 'Title', value: ticket?.title || '', placeholder: 'What will be different', maxLength: 300 }),
    field({ key: k('what'), label: 'What and why', type: 'textarea', value: ticket?.what || '' }),
    field({ key: k('criteria'), label: 'Done when', type: 'textarea', value: ticket?.criteria.map(({ text }) => text).join('\n') || '', hint: 'One per line. Say what can be checked.' }),
    el('div', { className: 'pair' },
      field({ key: k('type'), label: 'Type', value: ticket?.type || today.types[0], options: today.types }),
      field({ key: k('priority'), label: 'Priority', value: ticket?.priority || today.priorities[Math.floor(today.priorities.length / 2)], options: today.priorities })),
    known.length > 0 && field({ key: k('epic'), label: 'Epic', value: chosen, options: [...known, ['', 'A new epic']], onchange: (event) => { state.epic = event.target.value; redraw(); } }),
    typing && field({ key: k('newepic'), label: 'Name of the epic', maxLength: 300 }),
    el('details', { key: k('deps'), open: waits.length > 0, ontoggle: (event) => event.target.open && loadOpen() },
      el('summary', null, 'Waits for other tickets' + (waits.length ? ' (' + waits.length + ')' : '')),
      open.length > 0 && list(open.map((one) => el('label', { className: 'switch' },
        el('input', { type: 'checkbox', key: 'dep:' + one.id, checked: waits.includes(one.id), onchange: (event) => { state.waits = event.target.checked ? [...waits, one.id] : waits.filter((id) => id !== one.id); redraw(); } }),
        el('span', { className: 'grow' }, el('strong', null, one.id), el('span', { className: 'dim small' }, one.title))))),
      !state.tickets && dim('Getting the open tickets.'), state.tickets && !open.length && dim('There are no other open tickets.')),
  ];
  const values = () => {
    const fields = { title: valueOf(k('title')), what: valueOf(k('what')), criteria: lines(valueOf(k('criteria'))), type: valueOf(k('type')), priority: valueOf(k('priority')),
      epic: (known.length && valueOf(k('epic'))) || valueOf(k('newepic')), dependsOn: waits };
    if (!fields.title) return toast('Give it a title first.');
    if (!fields.epic) return toast('Name the epic first.');
    return fields;
  };
  const keys = ['title', 'what', 'criteria', 'type', 'priority', 'epic', 'newepic'].map(k);
  return { nodes, values, done: () => { clear(...keys); delete state.epic; delete state.waits; delete state.tickets; delete state.asked; } };
}

function writeTab(context, state) {
  const { today } = context;
  const { nodes, values, done } = form(context, undefined, state);
  const create = async () => {
    const fields = values();
    if (!fields) return;
    try {
      const { id } = await send({ action: 'create', ...fields, ...picked('w:who'), ready: state.ready ?? true });
      done();
      clear('w:who');
      navigate('ticket/' + id);
    } catch (error) { failed(error); }
  };
  return {
    nodes: [...nodes, agentField('w:who', 'Who builds it', today),
      choices({ key: 'w:ready', label: 'When', value: (state.ready ?? true) ? 'yes' : 'no', onchange: (value) => { state.ready = value === 'yes'; redraw(); },
        options: [['yes', today.labels.ready, 'A run can pick it up.'], ['no', today.labels.backlog, 'It waits until you move it.']] })],
    foot: canAct() && button('Create the ticket', create, { className: 'primary', disabled: app.busy }),
  };
}

function importTab(state) {
  const show = async () => {
    state.loading = true;
    delete state.problem;
    redraw();
    try {
      const label = valueOf('new:label');
      const { data } = await read('/api/issues' + (label ? '?label=' + encodeURIComponent(label) : ''));
      Object.assign(state, { issues: data.issues, label, chosen: [] });
    } catch (error) { state.problem = error.message; }
    state.loading = false;
    redraw();
  };
  const chosen = state.chosen || [], fresh = state.issues?.filter((one) => one.state === 'new') || [];
  const bring = async () => {
    try {
      await startJob({ action: 'import', numbers: chosen, ...state.label && { label: state.label } });
      delete state.issues;
      delete state.chosen;
    } catch (error) { failed(error); }
  };
  return {
    nodes: [
      field({ key: 'new:label', label: 'Only with this label', hint: 'Leave empty for every open issue.', maxLength: 300 }),
      bar(button(state.loading ? 'Asking GitHub' : 'Show the issues', show, { disabled: state.loading })),
      state.problem && el('div', { className: 'banner bad text', role: 'alert' }, state.problem),
      state.issues && el('h2', null, state.issues.length ? count(state.issues.length, 'open issue') + ' on GitHub' : 'No open issues found'),
      state.issues?.length > 0 && list(state.issues.map((one) => one.state === 'exists'
        ? el('div', { className: 'bar' }, el('span', { className: 'grow' }, one.number + ': ' + one.title), link('Already here as ' + one.ticket, 'ticket/' + one.ticket))
        : el('label', { className: 'switch' }, el('input', { type: 'checkbox', key: 'issue:' + one.number, checked: chosen.includes(one.number), onchange: (event) => { state.chosen = event.target.checked ? [...chosen, one.number] : chosen.filter((n) => n !== one.number); redraw(); } }),
          el('span', { className: 'grow' }, one.number + ': ' + one.title)))),
      dim('Anyone may have written these, so each waits as a draft until you accept it. Nothing is changed on GitHub.'),
    ],
    foot: canAct() && fresh.length > 0 && button(chosen.length ? 'Import ' + count(chosen.length, 'issue') : 'Choose issues to import', bring, { className: 'primary', disabled: app.busy || !chosen.length }),
  };
}

const readOnly = () => !canAct() && el('div', { className: 'banner' }, 'Nothing can be changed from here now: the board is read-only or there is no connection.');

function change(context, ticket, state) {
  const { params, today } = context, { id } = ticket;
  const top = [back(id, 'ticket/' + id), readOnly()];
  if (params.redraft) {
    if (!ticket.draft) return [...top, el('h1', null, 'Not a draft'), card(dim(id + ' was accepted, so an agent leaves it alone.'), bar(link('Change it yourself', 'new?edit=' + id, { className: 'button' })))];
    const revise = () => {
      const text = valueOf('r:text:' + id);
      if (!text) return toast('Say what should change first.');
      withAgent('r:who', 'Revise the draft', 'rewrites ' + id + '. It stays a draft until you accept it.', { action: 'draft', edit: id, text }, 'r:text:' + id);
    };
    return { body: [...top, el('h1', null, 'Revise ' + id), dim(ticket.title), el('div', { className: 'stack form' }, field({ key: 'r:text:' + id, label: 'What should change?', type: 'textarea', maxLength: 5000 }), agentField('r:who', 'Who rewrites it', today))],
      foot: canAct() && !today.problem && button('Revise the draft', revise, { className: 'primary', disabled: app.busy }) };
  }
  const { nodes, values, done } = form(context, ticket, state);
  const save = async () => {
    const fields = values();
    if (!fields) return;
    try {
      await send({ action: 'edit', id, version: ticket.fingerprint, ...fields });
      done();
      navigate('ticket/' + id);
    } catch (error) { failed(error); }
  };
  // Not asked of a ticket that cannot be changed, but of one only while the board cannot be reached.
  const fixed = canAct() && !can(ticket, 'edit');
  return { body: [...top, el('h1', null, 'Change ' + id), fixed && el('div', { className: 'banner warn' }, 'This ticket cannot be changed now: it is being built, or has work on a branch.'), el('div', { className: 'stack form' }, ...nodes)],
    foot: canAct() && !fixed && button('Save', save, { className: 'primary', disabled: app.busy }) };
}

export function render(context) {
  const { today, data, params } = context;
  const state = remember('new', {});
  if (data.ticket) return change(context, data.ticket, remember('change:' + data.ticket.id, {}));
  // A link that names a tab or an epic wins over what was last looked at.
  const asked = JSON.stringify(params);
  if (state.asked !== asked) Object.assign(state, { asked, tab: params.tab || state.tab });
  const ways = [['describe', 'Describe it'], ['write', 'Write it'], data.commands.issues && ['import', 'Import']].filter(Boolean);
  const at = ways.some(([id]) => id === state.tab) ? state.tab : 'describe';
  const write = writeTab(context, remember('write', {})), bring = importTab(remember('import', {}));
  // All stay in the page, so what is typed in one is there after a look at another.
  const panel = (id, ...nodes) => el('div', { className: 'stack form', hidden: at !== id }, ...nodes);
  return {
    body: [
      el('h1', null, 'New ticket'),
      readOnly(),
      today.problem && el('div', { className: 'banner warn text' }, today.problem),
      el('div', { className: 'choice form', role: 'group', ariaLabel: 'How to make it' }, ways.map(([id, label]) => button(label, () => { state.tab = id; redraw(); }, { key: 'tab:' + id, ariaPressed: String(at === id) }))),
      panel('describe', describeTab(context), data.draft?.draft && draftCard(data.draft)),
      panel('write', write.nodes),
      data.commands.issues && panel('import', bring.nodes),
    ],
    foot: at === 'write' ? write.foot : at === 'import' ? bring.foot : null,
  };
}
