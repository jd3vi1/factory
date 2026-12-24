/** One ticket: first what it asks of the person, then what it is, and everything that can be done with it. */
import { act, agentName, app, ask, back, bar, button, can, canAct, card, checkMeter, count, dim, el, go, link, list, mergeSteps, navigate, openRow, outbox, part, read, redraw, remember, send, text, track } from './core.js';
import { about, approve, askChanges, fileRoute, held, lineCounts, mayChange, picture } from './files.js';
import { fold, isShort, prose } from './reading.js';
import { answerBox, jobOf, liveButtons, questionBox } from './today.js';

export const title = 'Ticket';
export const tab = 'tickets';

const wide = () => matchMedia('(min-width: 900px)').matches;
const enc = encodeURIComponent;
const web = (address) => /^https?:\/\//.test(address || '');
const outside = (label, address, props) => web(address) && el('a', { href: address, target: '_blank', rel: 'noopener', ...props }, label);

/** The files and the changes take longer: the ticket is shown without waiting for them. */
const kept = () => remember('ticket', {});
function fetchMore(id) {
  for (const [name, path, pick] of [['files', '/api/files', (data) => data.files], ['changes', '/api/changes', (data) => data.branches]]) {
    const put = (value) => {
      const mine = (kept()[id] ??= {});
      if (JSON.stringify(mine[name]) === JSON.stringify(value)) return;
      mine[name] = value;
      redraw();
    };
    read(path + '?id=' + enc(id)).then(({ data }) => put(pick(data)), (error) => put({ error: error.message }));
  }
}
export async function load({ id = '' }) {
  const { data } = await read('/api/ticket?id=' + enc(id));
  fetchMore(data.id);
  return data;
}

async function askMerge(ticket) {
  let releases = false;
  try { releases = (await read('/api/commands')).data.releases; } catch { /* Then no release is offered. */ }
  const { mode, main, push } = app.today.git;
  const { pull } = ticket.needs;
  ask({
    title: 'Merge ' + ticket.id + '?', label: 'Merge',
    note: [ticket.title, '', pull ? 'Its pull request is merged into ' + main + ' on your Git host.' : 'Its branch is merged into ' + main + '. If ' + main + ' has moved, the branch is brought up to date and checked again first.',
      !pull && (push && mode !== 'local' ? main + ' is then pushed to the remote.' : 'Nothing is pushed.'), mergeSteps(app.today.git), 'This cannot be undone from the board.'].filter((one) => one !== false).join('\n'),
    fields: releases ? [{ key: 'release', label: 'Release it too', type: 'checkbox', hint: 'Runs the release after the merge.' }] : [],
    submit: async ({ release }) => {
      const answer = await send({ action: 'merge', ids: [ticket.id], release: Boolean(release) });
      if (answer.job) navigate('run/' + answer.job);
    },
  });
}

function askAgent(ticket) {
  const { agents } = app.today;
  const now = ticket.recommended || { agent: agents[0].id, model: '', effort: '', why: '' };
  const of = (id) => agents.find((one) => one.id === id) || agents[0];
  const options = (values) => values.map((value) => [value, value || 'Its usual one']);
  const models = (id) => [...new Set(['', ...of(id).models, id === now.agent ? now.model : ''])];
  ask({
    title: 'Agent for ' + ticket.id, label: 'Save the agent',
    fields: [{ key: 'agent', label: 'Agent', value: now.agent, options: agents.map((one) => [one.id, one.name]) },
      { key: 'model', label: 'Model', value: now.model || '', options: options(models(now.agent)) },
      { key: 'effort', label: 'Effort', value: now.effort || '', options: options(['', ...of(now.agent).efforts]) },
      { key: 'why', label: 'Why this one', value: now.why, required: true, maxLength: 300 }],
    submit: ({ agent, model, effort, why }) => send({ action: 'recommend', id: ticket.id, agent, model: model || Object.values(of(agent).models)[0] || '', ...effort && { effort }, why }),
  });
  const menu = (name) => document.querySelector('#dialog [data-key="' + name + '"]');
  menu('agent').onchange = () => {
    const id = menu('agent').value;
    for (const [name, values] of [['model', models(id)], ['effort', ['', ...of(id).efforts]]]) menu(name).replaceChildren(...options(values).map(([value, shown]) => el('option', { value }, shown)));
  };
}
/** Makes the ticket that draws the design, then opens it: building that one is what draws. */
function askDesign(ticket) {
  const missing = ticket.missingDesigns.length > 0, redo = !missing && ticket.designed;
  ask({
    title: (redo ? 'Redo the design of ' : 'Design ') + ticket.id, label: 'Make the design ticket',
    note: 'An agent draws it when you build that ticket, and you approve the drawing. ' + ticket.id + ' waits until then.',
    fields: [{ key: 'text', label: redo ? 'What should change?' : 'Anything to mind, if you like', type: 'textarea', required: redo }],
    submit: async ({ text }) => {
      const { id } = await send({ action: 'design', id: ticket.id, ...text && { text } });
      if (id) navigate('ticket/' + id);
    },
  });
}
function askWords(ticket) {
  ask({
    title: 'Note on ' + ticket.id, label: 'Add the note',
    fields: [{ key: 'note', label: 'The next run reads recent notes', type: 'textarea', required: true }],
    submit: ({ note }) => send({ action: 'note', id: ticket.id, text: note }),
  });
}
function askFile(ticket) {
  ask({
    title: 'Add a file to review to ' + ticket.id, label: 'Add the file',
    fields: [{ key: 'path', label: 'Path in the project', required: true, maxLength: 300 }, { key: 'what', label: 'What to look for', required: true, maxLength: 300 }],
    submit: ({ path, what }) => send({ action: 'review-add', id: ticket.id, path, what }),
  });
}
function askMove(ticket) {
  const statuses = app.today.statuses.filter((one) => !one.asks && one.id !== ticket.status);
  ask({
    title: 'Move ' + ticket.id, label: 'Move',
    note: 'Moving to ' + statuses.filter((one) => one.closed).map((one) => one.label).join(' or ') + ' closes it without ' + (ticket.needs?.kind === 'merge' ? 'merging its finished branch, which is kept.' : 'running it.') + ' Tickets that depend on it stop waiting.',
    fields: [{ key: 'status', label: 'Move to', options: statuses.map((one) => [one.id, one.label]) }],
    submit: ({ status }) => send({ action: 'move', id: ticket.id, status }),
  });
}

const HALTS = { limit: 'Out of usage', answered: 'Ready to go on', stopped: 'Stopped' };
const until = (seconds) => (seconds && seconds * 1000 > Date.now() ? 'It can go on at ' + new Date(seconds * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '.' : 'The limit has reset.');

/** What is asked of the person or going on now: a heading, what to say, the main actions and the colour of the track. */
function asked(ticket) {
  const { id, needs, stopped } = ticket, route = 'build?ids=' + enc(id);
  const run = app.today.runs.find((one) => one.ticket === id);
  if (ticket.live) {
    const job = run && jobOf(run), where = 'run/' + enc(job ? job.id : id);
    if (run?.state === 'dead') return { head: 'Broke off', tone: 'bad', body: [text('It ended without a word during: ' + run.phase + '. The work so far is kept.')], main: [canAct() && go('Go on', route, { className: 'button primary' })] };
    if (run?.question) return { head: 'Question', tone: 'warn', words: 'Waits for your answer', body: [...questionBox(run), liveButtons(run)], main: [go('Watch', where, { className: 'button' })] };
    return {
      head: 'Being built', tone: 'info', words: run?.gate ? 'Running the checks' : 'Being built',
      body: [text(run?.activity || run?.phase || ticket.live), run?.gate && checkMeter(run.gate), run && liveButtons(run), dim('It can be changed again when the run ends.')],
      main: [go('Watch', where, { className: 'button primary' })],
    };
  }
  if (needs?.kind === 'answer') {
    if (!ticket.plan) return { head: 'Question', tone: 'warn', words: 'Waits for your answer', body: [text(needs.question), ...answerBox(ticket)], main: [] };
    return {
      head: 'Plan to approve', tone: 'warn', words: 'Waits for you to read the plan',
      body: [text(needs.question), text(ticket.plan), can(ticket, 'accept') && dim('To change it, answer with what to do instead.'), ...answerBox(ticket)],
      main: [can(ticket, 'accept') && button('Accept the plan', act({ action: 'accept', id }), { className: 'primary', disabled: app.busy, key: 'accept' })],
    };
  }
  if (needs?.kind === 'approve') {
    const waiting = outbox().find((one) => one.id === id);
    return {
      head: 'Your review', tone: 'warn', words: (ticket.draws ? 'Drawn' : 'Built') + ', and waits for your review',
      body: [needs.question !== 'Waits for your approval.' && prose(needs.question), text(ticket.draws ? 'Look at the design, then approve it or say what should change. What depends on it is built from what you approve.' : 'Look at it, then approve it or say what should change.'), ticket.draws && drawn(ticket), bar(go('See the files', 'files/' + enc(id))), ...(waiting ? held(ticket, waiting) : [])],
      main: [mayChange(ticket) && button('Ask for changes', () => askChanges(ticket), { key: 'changes' }),
        can(ticket, 'approve') && button('Approve', approve(ticket), { className: 'primary', disabled: app.busy, key: 'approve' })],
    };
  }
  if (needs?.kind === 'merge') {
    return {
      head: 'Ready to merge', tone: 'good', words: 'Built, and the checks passed',
      body: [text(needs.question), needs.link && bar(outside(needs.link.label, needs.link.url, { className: 'button' })), bar(go('See the files', 'files/' + enc(id)))],
      main: [canAct() && button('Merge', () => askMerge(ticket), { className: 'primary', disabled: app.busy, key: 'merge' })],
    };
  }
  if (stopped) {
    const { kind } = stopped;
    return {
      head: HALTS[kind], words: HALTS[kind], tone: kind === 'stopped' ? 'bad' : 'warn',
      body: [text(kind === 'limit' ? agentName(stopped.agent) + ' ran out of usage. ' + until(stopped.resetsAt) : kind === 'answered' ? 'You have dealt with it. Build it to go on.' : 'The last run ended: ' + stopped.outcome.toLowerCase() + '.'),
        stopped.why && text(stopped.why, 'small')],
      main: [can(ticket, 'run') && go(kind === 'limit' ? 'Go on or hand over' : 'Go on', route, { className: 'button primary' })],
    };
  }
  if (ticket.draft && !closed(ticket)) {
    return {
      head: 'Draft to read', tone: 'info', words: 'Waits for you to read it',
      body: [ticket.source && el('p', { className: 'warn' }, 'Imported from ' + ticket.source + '. Anyone can write an issue, and an agent with a shell will act on this text. Read all of it before accepting.'),
        ticket.source && bar(outside('Open the issue', ticket.source, { className: 'button' })), text('Read it, then accept it if it should be built.')],
      main: [can(ticket, 'edit') && go('Edit', 'new?edit=' + enc(id)), can(ticket, 'accept') && button('Accept the draft', act({ action: 'accept', id }), { className: 'primary', disabled: app.busy, key: 'accept' })],
    };
  }
  if (closed(ticket)) return { head: null, tone: 'good', words: ticket.version ? 'Released in ' + ticket.version : 'Finished', body: [], main: [] };
  if (can(ticket, 'run')) return { head: null, tone: 'info', words: 'Ready to build', body: [], main: [go('Build', route, { className: 'button primary' })] };
  const why = ticket.waitingOn.length ? 'It waits for ' + ticket.waitingOn.join(', ') + '.' : ticket.missingDesigns.length ? 'It needs its design first: ' + ticket.missingDesigns.join(', ') + '.' : null;
  const design = can(ticket, 'design') && ticket.missingDesigns.length > 0;
  return {
    head: why && 'Not ready yet', words: why ? 'Not ready yet' : app.today.statuses.find((one) => one.id === ticket.status)?.label, tone: 'info',
    body: [why && text(why), design && ticket.waitingOn.length > 0 && text('It also needs its design: ' + ticket.missingDesigns.join(', ') + '.')],
    main: [design && button('Make its design', () => askDesign(ticket), { className: 'primary', key: 'design' })],
  };
}
const closed = (ticket) => ticket.group === 'finished' || ticket.group === 'against';

/** The files of one kind as buttons, a picture as itself. */
const thumbs = (ticket, files, key, width) => el('div', { className: 'pair' }, files.map((file) => el('a', { className: 'button stack', href: '#/' + fileRoute(ticket.id, file), key: key + file.path },
  file.kind === 'image' && file.url && picture(file, width),
  el('span', null, file.path.split('/').at(file.path.endsWith('/') ? -2 : -1)),
  file.what && !ticket.draws && el('span', { className: 'dim small' }, file.what),
  file.problem && el('span', { className: 'small warn' }, 'Missing'))));

/** A design is reviewed by looking at it, so its pictures come first and large. */
function drawn(ticket) {
  const { files } = kept()[ticket.id] || {};
  const found = Array.isArray(files) ? files.filter((one) => one.group === 'review') : [];
  return found.length > 0 && thumbs(ticket, found, 'drawn:', 320);
}

/** What to look at, and apart from that the changed files, which can be many. */
function filesParts(ticket) {
  const { files, changes } = kept()[ticket.id] || {};
  const group = (name, heading) => {
    const found = Array.isArray(files) ? files.filter((one) => one.group === name) : [];
    // Those of a design that waits for its review are in the box above.
    if (name === 'review' && ticket.draws && ticket.needs?.kind === 'approve') return false;
    return found.length > 0 && fold({ key: name + ':' + ticket.id, title: heading, note: count(found.length, 'file'), open: name === 'review' || found.length <= 6 }, thumbs(ticket, found, 'thumb:' + name, 140));
  };
  const changed = Array.isArray(changes) ? changes.flatMap((branch) => branch.files.map((file) => ({ ...file, group: 'change', branch: branch.name }))) : [];
  const look = [
    !files && (ticket.review.length > 0 || ticket.designs) && dim('Loading the files.'),
    files?.error && el('p', { className: 'bad' }, files.error),
    group('review', 'Files to review'), group('design', 'Designs'), group('made', 'New pictures'),
  ];
  return { look, changed: [
    changes?.error && el('p', { className: 'bad' }, changes.error),
    changed.length > 0 && fold({ key: 'changed:' + ticket.id, title: 'What changed', note: count(changed.length, 'file'), open: changed.length <= 6 }, list(changed.map((file) => openRow(file.path, lineCounts(file), fileRoute(ticket.id, file))))),
  ] };
}

function more(ticket) {
  const { id } = ticket;
  const actions = [
    can(ticket, 'edit') && go('Edit', 'new?edit=' + enc(id)),
    ticket.draft && can(ticket, 'edit') && go('Redraft', 'new?redraft=' + enc(id)),
    can(ticket, 'recommend') && button('Agent', () => askAgent(ticket), { key: 'agent' }),
    can(ticket, 'design') && !ticket.missingDesigns.length && button(ticket.designed ? 'Redo the design' : 'Design it first', () => askDesign(ticket), { key: 'design' }),
    can(ticket, 'note') && button('Add note', () => askWords(ticket), { key: 'note' }),
    can(ticket, 'note') && button('Add a file to review', () => askFile(ticket), { key: 'file' }),
    can(ticket, 'move') && button('Move', () => askMove(ticket), { key: 'move' }),
  ].filter(Boolean);
  return actions.length > 0 && part('More', el('div', { className: 'pair' }, actions));
}

export function render({ today, data: ticket, params }) {
  const { id, recommended: by, spend } = ticket;
  const now = asked(ticket), main = now.main.filter(Boolean), side = wide();
  const status = today.statuses.find((one) => one.id === ticket.status);
  const { look, changed } = filesParts(ticket), reviewing = ticket.needs?.kind === 'approve' || ticket.needs?.kind === 'merge';
  const steps = ticket.group !== 'against' && track(ticket.step, now.tone, now.words);
  if (steps) steps.classList.add('full');
  const body = [
    params.from === 'today' ? back('Today', 'today') : back('Tickets', 'tickets'),
    el('div', { className: 'stack' }, dim([id, ticket.priority, ticket.type, ticket.epic, status?.label, ticket.draft && 'draft'].filter(Boolean).join(', ')), el('h1', null, ticket.title), steps),
    now.head && part(now.head, card(...now.body.filter(Boolean), side && main.length > 0 && bar(...main))),
    !now.head && side && main.length > 0 && bar(...main),
    el('div', { className: 'sides' },
      el('div', null,
        // Work to review is looked at first; what was asked for is behind it.
        reviewing && look,
        ...about(ticket),
        ticket.dependsOn.length > 0 && part('Depends on', list(ticket.dependsOn.map((other) => openRow(other, ticket.waitingOn.includes(other) ? 'Still open' : 'Closed', 'ticket/' + enc(other))))),
        !reviewing && look, changed),
      el('div', null,
        part('Attempts', text(ticket.attempts ? [count(ticket.attempts, 'attempt') + ', last: ' + (ticket.lastOutcome || 'unknown').toLowerCase(), spend.time && 'agent time ' + spend.time, spend.cost && 'cost ' + spend.cost, spend.tokens && 'tokens ' + spend.tokens].filter(Boolean).join(', ') + '.' : 'None yet.'),
          ticket.lastAt && dim('Last one started ', el('span', { since: ticket.lastAt }), ' ago.')),
        ticket.notes.length > 0 && fold({ key: 'notes:' + id, title: 'Notes', note: count(ticket.notes.length, 'note'), peek: ticket.notes.at(-1).text, open: isShort(ticket.notes.map((note) => note.text).join('')) }, list(ticket.notes.map((note) => el('div', null, dim(note.date), prose(note.text))))),
        by && !closed(ticket) && part('Agent', text(agentName(ticket.owner || by.agent) + (ticket.owner && ticket.owner !== by.agent ? ', which holds the work so far.' : ' ' + by.model + (by.effort ? ', ' + by.effort + ' effort' : '') + '. ' + by.why))),
        ticket.source && !ticket.draft && part('Source', web(ticket.source) ? bar(outside('Open the source', ticket.source, { className: 'button' })) : text(ticket.source)),
        ticket.dependsOn.length === 0 && ticket.waitingOn.length > 0 && part('Waits for', bar(ticket.waitingOn.map((other) => link(other, 'ticket/' + enc(other))))),
        more(ticket))),
  ];
  if (side) return { body, foot: [] };
  // What is asked is at the top of the page, which may be far from here.
  const box = [...body[2]?.querySelectorAll?.('textarea') || []][0];
  const answer = !main.length && box && button('Answer', () => { const now = document.querySelector('#screen textarea'); now?.scrollIntoView({ block: 'center' }); now?.focus({ preventScroll: true }); }, { className: 'primary', key: 'to-answer' });
  const files = main.length < 2 && ticket.review.length > 0 && go('See the files', 'files/' + enc(id));
  return { body, foot: [files, ...main.slice(-2), answer].filter(Boolean) };
}
