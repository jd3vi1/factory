/** What will be built, who builds it and how, before anything starts. */
import { agentName, app, ask, back, bar, button, canAct, card, choices, clear, count, dim, el, field, fields, go, list, navigate, part, read, redraw, remember, send, text, toast, together, valueOf } from './core.js';

export const title = 'Build';
export const tab = 'tickets';
export const needsRows = true;

const memory = () => remember('build', { at: null, agents: null, asked: 0 });
const idsOf = ({ ids }) => (ids ? ids.split(',').filter(Boolean) : []);

export async function load(params) {
  const mine = memory(), at = JSON.stringify(params), ids = idsOf(params);
  if (mine.at !== at) Object.assign(mine, { at, agent: null, parallel: null, epic: params.epic ?? '' });
  // Asking the agents starts their CLIs: the screen does not wait for it.
  if (Date.now() - mine.asked > 60_000) {
    mine.asked = Date.now();
    read('/api/agents').then(({ data }) => { mine.agents = data; redraw(); }, () => { mine.asked = 0; });
  }
  if (ids.length !== 1) return { ticket: null };
  try { return { ticket: (await read('/api/ticket?id=' + encodeURIComponent(ids[0]))).data }; } catch (error) {
    if (error.status === 404) return { ticket: null };
    throw error;
  }
}

// Usage limits, as far as the agents have said.
const usageOf = (id) => memory().agents?.find((one) => one.id === id);
const isLow = (id) => ['out', 'nearly out'].includes(usageOf(id)?.state);
function fullest(id) {
  return usageOf(id)?.windows.filter((window) => ['5h', 'weekly', 'limit'].includes(window.name)).sort((a, b) => b.usedPercent - a.usedPercent)[0];
}
function until(seconds) {
  const minutes = Math.max(1, Math.round((seconds * 1000 - Date.now()) / 60000));
  return 'resets in ' + (minutes < 60 ? minutes + 'm' : minutes < 1440 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : Math.floor(minutes / 1440) + 'd ' + Math.floor(minutes % 1440 / 60) + 'h');
}
function usageText(id) {
  const full = fullest(id);
  if (!usageOf(id)) return '';
  return full ? Math.round(full.usedPercent) + '% used' + (isLow(id) && full.resetsAt ? ', ' + until(full.resetsAt) : '') : 'limits not known';
}
/** The agent a run of this ticket uses if nothing else is chosen. */
const agentNow = (ticket) => ticket.owner || ticket.recommended?.agent || app.today.defaultAgent;
/** The other installed agents, those with the most room first. */
function others(ticket) {
  const order = ['ready', 'filling', 'unknown', 'nearly out', 'out'], at = (id) => { const usage = usageOf(id); return usage ? order.indexOf(usage.state) : 2; };
  return app.today.agents.map((one) => one.id).filter((id) => id !== agentNow(ticket) && usageOf(id)?.state !== 'missing').sort((a, b) => at(a) - at(b));
}
function chosenAgent(ticket, hand) {
  const now = agentNow(ticket), rest = others(ticket);
  // One that cannot work is not offered first while another can.
  return memory().agent || (hand && rest[0]) || (isLow(now) && rest.find((id) => ['ready', 'filling'].includes(usageOf(id)?.state))) || now;
}

const agentOf = (id) => app.today.agents.find((one) => one.id === id) || { models: [], efforts: [] };
/** Choosing for one ticket. */
function who(ticket, hand) {
  const now = agentNow(ticket), agent = chosenAgent(ticket, hand), rec = ticket.recommended;
  const usual = (value, fallback) => (agent === rec?.agent && value ? 'As the ticket says (' + value + ')' : fallback);
  return part('Who builds it', fields(
    field({ key: 'agent', label: 'Agent', value: agent, options: [now, ...others(ticket)].map((id) => [id, agentName(id) + (usageOf(id) ? ' (' + usageText(id).split(',')[0] + ')' : '')]),
      onchange: (event) => { memory().agent = event.target.value; clear('model', 'effort'); redraw(); } }),
    field({ key: 'model', label: 'Model', options: [['', usual(rec?.model, 'Its usual model')], ...agentOf(agent).models.map((one) => [one, one])] }),
    agentOf(agent).efforts.length > 0 && field({ key: 'effort', label: 'Effort', options: [['', usual(rec?.effort, 'Its usual effort')], ...agentOf(agent).efforts.map((one) => [one, one])] })),
    isLow(agent) ? el('p', { className: 'bad' }, agentName(agent) + ' is at ' + usageText(agent) + '. The run will not start, or stop before it finishes.')
      : agent !== now && ticket.owner ? text(agentName(agent) + ' takes over from ' + agentName(now) + ' and goes on with the work done so far.')
      : ticket.owner ? dim(agentName(now) + ' has work on the branch. Choosing another agent hands that work over.')
      : ticket.stopped?.kind === 'stopped' && ticket.stopped.outcome === 'Blocked' ? dim('It stopped on something it could not solve. Run it again if that is dealt with, or add a note first.') : null);
}

/** Why a ticket cannot be built now. */
function why(row, id) {
  if (!row) return 'There is no ticket ' + id + '.';
  if (row.group === 'building') return 'It is being built, or still stopping.';
  if (row.needs) return 'It waits for you first.';
  if (row.draft) return 'It is a draft. Accept it first.';
  if (row.waitingOn.length) return 'Waits for ' + row.waitingOn.join(', ') + '.';
  if (row.noDesign) return 'Needs its design first.';
  return 'It cannot be built now.';
}
/** A read-only board is told that nothing may be done, so it goes by what else is known. */
const runnable = (row) => Boolean(row) && (row.can.includes('run') || (app.today.readOnly && ['next', 'later'].includes(row.group) && !row.draft && !row.waitingOn.length && !row.noDesign));
/** The tickets of the queue in the order they are taken: in progress, then ready, then the backlog, by priority. */
function queue(rows, epic) {
  const column = (row) => app.today.statuses.findIndex((status) => status.id === row.column), priority = (row) => app.today.priorities.indexOf(row.priority);
  const open = [...rows.values()].filter((row) => (!epic || row.epic.includes(epic)) && !row.draft && !row.needs && ['next', 'later', 'needs'].includes(row.group));
  open.sort((a, b) => column(a) - column(b) || priority(a) - priority(b) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return { ready: open.filter(runnable), waiting: open.filter((row) => !runnable(row) && row.waitingOn.length) };
}
const entry = (row, note) => el('div', null, el('strong', null, row.title),
  dim([row.id, agentName(row.agent) + (row.model && agentOf(row.agent).models.includes(row.model) ? ' ' + row.model : ''), note].filter(Boolean).join(', ')));

function ending() {
  const { mode, main, push } = app.today.git;
  if (mode === 'merge') return 'When the checks pass, the work is merged into ' + main + (push ? ' and pushed, with nobody asked first.' : ', with nobody asked first. Nothing is pushed.');
  return mode === 'pr' ? 'When the checks pass, a pull request is opened for you to merge.' : 'When the checks pass, the work waits on its own branch for you to merge.';
}

async function start(body) {
  try {
    const answer = await send(body);
    memory().at = null;
    navigate('run/' + answer.job);
  } catch (error) { toast(error.message); }
}
function body(ids, ticket, runnable) {
  // One ticket has nothing to run beside it.
  const parallel = runnable.length < 2 ? 1 : Math.min(8, runnable.length, Number(memory().parallel ?? (ids.length ? 1 : 2)));
  const unattended = valueOf('unattended') === true, budget = valueOf('budget'), retries = valueOf('retries');
  const agent = ticket && valueOf('agent'), model = ticket && valueOf('model'), effort = ticket && valueOf('effort');
  return {
    action: 'run', ids: ids.length ? runnable.map((row) => row.id) : [], parallel: unattended ? 1 : parallel,
    ...(!ids.length && memory().epic && { epic: memory().epic }),
    ...(agent && (agent !== agentNow(ticket) || model || effort) && { agent, ...(model && { model }), ...(effort && { effort }) }),
    ...(budget && { budget: Number(budget) }),
    ...(valueOf('wait') === true && { wait: true }),
    ...(retries !== '' && { retries: Number(retries) }),
    ...(unattended && { unattended: true }),
  };
}

/** One after the other, or several at once: a choice of two, or with more tickets a field among the others. */
function atOnce(total, chosen) {
  const value = String(memory().parallel ?? (chosen ? 1 : 2));
  const pick = (next) => { memory().parallel = next; redraw(); };
  if (total < 2) return {};
  if (total === 2) return { choice: choices({ key: 'parallel-two', label: 'How', value, onchange: pick, options: [['1', 'One after the other', 'Uses the least memory'], ['2', 'Both at once', 'Faster, uses more of your limits']] }) };
  return { row: field({ key: 'parallel', label: 'At the same time', value: String(Math.min(Number(value), total)), onchange: (event) => pick(event.target.value),
    options: Array.from({ length: Math.min(8, total) }, (_, at) => [String(at + 1), at ? String(at + 1) : '1, one after the other']), hint: 'More is faster, but uses more memory and usage at once.' }) };
}

export function render({ today, rows, data, params }) {
  const ids = idsOf(params), mine = memory(), { ticket } = data;
  const one = ids.length === 1 ? ids[0] : null;
  const found = ids.map((id) => ({ id, row: rows.get(id) }));
  const chosen = ids.length > 0 && together(found.map(({ row }) => row).filter(Boolean));
  const { ready, waiting } = chosen ? { ready: [...chosen.now, ...chosen.then], waiting: [] } : queue(rows, mine.epic);
  const first = chosen ? chosen.now : ready, after = chosen ? chosen.then : [];
  const left = found.filter(({ row }) => !ready.includes(row));
  const single = one && ticket && ready.length ? ticket : null;
  // What a ticket that is left out waits for, where choosing that too would do.
  const wider = chosen && [...ids, ...left.flatMap(({ row }) => (row?.can.includes('queue') ? row.waitingOn : []))].filter((id, at, all) => all.indexOf(id) === at);
  const more = chosen && wider.length > ids.length && together(wider.map((id) => rows.get(id)).filter(Boolean));
  const helps = more && more.now.length + more.then.length > ready.length;
  const agents = [...new Set(single ? [chosenAgent(single, params.hand)] : ready.map((row) => row.agent))];
  const unit = today.budgetUnit === 'usd' ? 'dollars' : today.budgetUnit;
  const names = today.epics.filter((name) => !name.includes(','));

  const content = [
    one ? back(one, 'ticket/' + one) : back('Tickets', 'tickets'),
    el('h1', null, ids.length ? 'Build ' + count(ready.length || ids.length, 'ticket') : 'Build the queue'),
    today.problem && el('div', { className: 'banner warn' }, text(today.problem)),
    !ids.length && names.length > 1 && fields(field({ key: 'epic', label: 'Epic', value: mine.epic, options: [['', 'Every epic'], ...names.map((name) => [name, name])],
      onchange: (event) => { mine.epic = event.target.value; redraw(); }, hint: 'An epic also takes in those whose name contains it.' })),
    !ids.length && dim('In progress first, then ready, then the backlog. Drafts and tickets waiting for you are left alone.'),
    after.length > 0 && el('h2', null, 'Starts first'),
    first.length > 0 && list(first.map((row) => entry(row, row.attempts ? 'goes on with its work' : ''))),
    after.length > 0 && part('Then, by themselves', list(after.map((row) => entry(row, 'after ' + row.waitingOn.join(', ')))), dim('Each starts as soon as the work it waits for is merged. If that work stops, what waits for it is not started.')),
    waiting.length > 0 && part('Waits for others', list(waiting.map((row) => entry(row, 'waits for ' + row.waitingOn.join(', ')))), dim('These are built only when what they wait for is finished.')),
    left.length > 0 && part(ready.length ? 'Left out' : 'Not now', list(left.map(({ id, row }) => el('div', null, el('strong', null, row?.title ?? id), dim(id + '. ' + why(row, id)), row && bar(go('Open ' + id, 'ticket/' + id))))),
      helps && bar(go('Add what they wait for', 'build?ids=' + wider.map(encodeURIComponent).join(','), { className: 'button primary' }))),
    !ids.length && !ready.length && card(text('Nothing is ready to build.'), bar(go('Write a ticket', 'new'), go('See the tickets', 'tickets'))),
  ];
  if (!ready.length) return content;
  const low = agents.filter(isLow), sideBySide = atOnce(ready.length, ids.length);
  content.push(
    single && who(single, params.hand),
    sideBySide.choice,
    part(sideBySide.choice ? '' : 'How', fields(sideBySide.row, field({ key: 'budget', label: 'Stop at this cost', unit, type: 'number', min: 0.01, step: 'any', inputMode: 'decimal', placeholder: 'No limit', hint: 'A ticket the rest is not likely to cover is not started.' }),
    el('details', { data: { key: 'more' } }, el('summary', { key: 'more-title' }, 'More'), el('div', { className: 'stack' },
      field({ key: 'wait', label: 'Wait for usage limits', type: 'checkbox', hint: 'When an agent runs out, wait for the reset and go on.' }),
      field({ key: 'retries', label: 'Tries after a failed check', options: [['', 'Once, as usual'], ['0', 'None'], ['2', 'Twice'], ['3', 'Three times']] }),
      // An unattended run cannot hand work over.
      !(single?.owner && chosenAgent(single, params.hand) !== single.owner) && field({ key: 'unattended', label: 'Unattended', type: 'checkbox', hint: 'Good for overnight. It asks nothing, goes one ticket at a time, and writes a summary.' }))))),
    card(
      !single && low.map((id) => el('p', { className: 'bad' }, agentName(id) + ' is at ' + usageText(id) + '. Its tickets may not start, or stop before they finish.')),
      agents.filter((id) => !isLow(id) && fullest(id)).map((id) => text(agentName(id) + ' has ' + Math.max(0, 100 - Math.round(fullest(id).usedPercent)) + '% of its usage left.')),
      !mine.agents && dim('Asking the agents about their limits.'),
      el('p', { className: today.git.mode === 'merge' ? 'warn' : '' }, ending()),
      dim('This uses your agent’s allowance. Your checkout stays as it is, except that ticket edits are committed first.')),
  );
  if (today.readOnly) content.push(dim('This board is read-only, so nothing can be started from here.'));
  const startIt = () => {
    const request = body(ids, single, ready);
    // Merging with nobody asked cannot be undone from here.
    if (today.git.mode !== 'merge') return start(request);
    ask({ title: 'Start building?', note: ending(), label: 'Start building', submit: () => start(request) });
  };
  return { body: content, foot: canAct() && !today.problem ? [button('Start building', startIt, { className: 'primary', key: 'start', disabled: app.busy })] : [] };
}
