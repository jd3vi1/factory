/** One ticket: first what it asks of the person, then what it is, and everything that can be done with it. */
import { act, agentName, app, ask, back, bar, button, can, canAct, checkMeter, chip, clear, count, dim, el, field, go, goOn, heldText, list, mergeSteps, navigate, openRow, outbox, part, read, redraw, remember, send, sendWords, stand, tag, text, toast, track, typeTag, unsend, valueOf, waitText } from './core.js';
import { about, approve, askChanges, fileRoute, held, lineCounts, mayChange, picture } from './files.js';
import { fold, isShort, prose } from './reading.js';
import { offered, pickProposals, proposals } from './proposals.js';
import { handButton, jobOf, liveButtons, questionBox } from './today.js';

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
    title: 'Merge ' + ticket.id + '?', label: 'Merge', final: true,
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

/** The choice pressed for each ticket, until it is sent. */
const picks = () => remember('picks', {});
/** Where an answer is chosen or written, or waits to be sent. */
function answerBox(ticket) {
  const key = 'answer:' + ticket.id, waiting = outbox().find((one) => one.id === ticket.id);
  if (waiting) {
    return [tag(waiting.problem ? 'Not sent' : 'Waiting to send', waiting.problem ? 'bad' : 'wait'), text(waiting.text), dim(waiting.problem || 'Kept on this device. It is sent when you are back online.'),
      bar(button('Change', () => { unsend(waiting.id); const box = [...document.querySelectorAll('textarea')].find((one) => one.dataset.key === key); if (box) { box.value = waiting.text; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); } }), button('Do not send', () => unsend(waiting.id)))];
  }
  if (app.today.readOnly || !ticket.can.includes('answer')) return [];
  // The choices of a question that is gone say nothing about this one.
  const choices = ticket.plain?.choices || [], picked = choices.find(({ label }) => label === picks()[ticket.id])?.label;
  const sendIt = async (start) => {
    const value = [picked, valueOf(key)].filter(Boolean).join('. ');
    if (!value) return toast(choices.length ? 'Choose one, or write an answer first.' : 'Write an answer first.');
    const deliver = async () => {
      const sent = await sendWords('answer', ticket.id, value, { start });
      clear(key);
      delete picks()[ticket.id];
      if (!sent) return;
      const problem = start && await goOn(ticket.id);
      toast(problem ? 'Your answer is kept, but nothing was started: ' + problem : 'Answered ' + ticket.id + (start ? ', and building it. ' : '. '), !start && go('Build it', 'build?ids=' + ticket.id));
    };
    // Merging with nobody asked cannot be undone from here.
    if (start && app.today.git.mode === 'merge') return ask({ title: 'Answer and build ' + ticket.id + '?', label: 'Answer and build', note: 'When the checks pass, the work is merged into ' + app.today.git.main + ' with nobody asked first.', submit: deliver });
    try { await deliver(); } catch (error) { toast(error.message); }
  };
  return [choices.length > 0 && el('div', { className: 'answers', role: 'group', ariaLabel: 'Your choice' }, choices.map(({ label, about: hint }) => button([el('span', null, label), hint && el('span', { className: 'dim small' }, hint)],
    () => { picks()[ticket.id] = picked === label ? undefined : label; redraw(); }, { key: 'pick:' + ticket.id + ':' + label, ariaPressed: String(picked === label) }))),
  field({ key, label: choices.length ? 'Anything to add, or another answer' : 'Your answer', type: 'textarea', rows: 2 }), bar(button('Answer and build', () => sendIt(true), { className: 'primary', disabled: app.busy || Boolean(app.today.problem), key: 'send:' + ticket.id }), button('Only answer', () => sendIt(false), { disabled: app.busy, key: 'only:' + ticket.id }))];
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
    if (run?.waits) return { head: 'Waits its turn', tone: 'info', words: 'Waits for ' + run.waits.id, body: [text(waitText(run))], main: [go('Watch', where, { className: 'button' })] };
    const own = job?.ids.length === 1 ? job : undefined;
    if (!run && ticket.queued) {
      return { head: 'Queued', tone: 'info', words: 'Queued', body: [text(ticket.waitingOn.length ? 'It starts by itself when ' + ticket.waitingOn.join(' and ') + (ticket.waitingOn.length > 1 ? ' are' : ' is') + ' finished.' : 'It is part of a run that has not come to it yet, or is just starting.')], main: [] };
    }
    if (run?.limit) {
      return { head: 'Out of usage', tone: 'warn', words: 'Waits for the limit to reset', body: [text(heldText(run)), text('The work so far is kept. To go on now, hand it to another agent.')],
        main: [go('Watch', where, { className: 'button' }), handButton(run, own, { className: 'primary' })] };
    }
    return {
      head: 'Being built', tone: 'info', words: run?.gate ? 'Running the checks' : 'Being built',
      body: [text(run?.activity || run?.phase || ticket.live), run?.gate && checkMeter(run.gate), run && liveButtons(run), dim('It can be changed again when the run ends.')],
      main: [run && handButton(run, own), go('Watch', where, { className: 'button primary' })],
    };
  }
  if (needs?.kind === 'answer') {
    if (!ticket.plan) return { head: 'Question', tone: 'warn', words: 'Waits for your answer', body: [prose(needs.question), (ticket.review.length > 0 || ticket.designs) && bar(go('See the files', 'files/' + enc(id))), ...answerBox(ticket)], main: [] };
    return {
      head: 'Plan to approve', tone: 'warn', words: 'Waits for you to read the plan',
      body: [text(needs.question), text(ticket.plan), can(ticket, 'accept') && dim('To change it, answer with what to do instead.'), ...answerBox(ticket)],
      main: [can(ticket, 'accept') && button('Accept the plan', act({ action: 'accept', id }), { className: 'primary', disabled: app.busy, key: 'accept' })],
    };
  }
  if (needs?.kind === 'approve') {
    const waiting = outbox().find((one) => one.id === id), { mode } = ticket;
    const chosen = mode === 'plan' ? offered(ticket) : null;
    const [head, says] = {
      plan: ['Is this the right work?', chosen?.open.length ? 'Approving creates the tickets you leave ticked, linked to this plan and to each other. They can start once the plan is released.' : 'This plan proposes no tickets, so approving it creates none. If work should follow, ask for changes and say so.'],
      design: ['Is this what should be built?', ticket.next.length ? 'Approving lets ' + ticket.next.join(' and ') + ' be built from this drawing, once this ticket is released.' : 'What depends on it is built from what you approve.'],
      build: ['Does it do what you asked for?', 'Look at the files, then approve it or say what should change.'],
    }[mode];
    return {
      head, tone: 'warn', words: 'Waits for your ' + (mode === 'build' ? 'review' : 'approval'),
      body: [needs.question !== 'Waits for your approval.' && prose(needs.question), text(says), chosen?.blocked && el('p', { className: 'warn', role: 'status' }, chosen.blocked), mode === 'build' && bar(go('See the files', 'files/' + enc(id))), ...(waiting ? held(ticket, waiting) : [])],
      main: [mayChange(ticket) && button('Ask for changes', () => askChanges(ticket), { key: 'changes' }),
        can(ticket, 'approve') && button(chosen?.open.length ? 'Approve and create ' + count(chosen.keys.length, 'ticket') : 'Approve', approve(ticket, null, chosen?.only), { className: 'yes', disabled: app.busy || Boolean(chosen?.blocked), key: 'approve' })],
    };
  }
  if (needs?.kind === 'merge') {
    return {
      head: 'Ready to merge', tone: 'good', words: 'Built, and the checks passed',
      body: [text(needs.question), text('Merging cannot be undone from the board.', 'small dim'), needs.link && bar(outside(needs.link.label, needs.link.url, { className: 'button' })), bar(go('See the files', 'files/' + enc(id)))],
      main: [canAct() && button('Merge', () => askMerge(ticket), { className: 'yes', disabled: app.busy, key: 'merge' })],
    };
  }
  if (stopped) {
    const { kind } = stopped;
    return {
      head: stopped.approved ? 'Approved' : HALTS[kind], words: stopped.approved ? 'Approved. One last run finishes it' : HALTS[kind], tone: kind === 'stopped' ? 'bad' : 'warn',
      body: [text(kind === 'limit' ? agentName(stopped.agent) + ' ran out of usage. ' + until(stopped.resetsAt) : kind === 'answered' ? (stopped.approved ? 'One last run' : 'You have dealt with it. One more run') + ' finishes it' + (ticket.next.length ? ', and then ' + ticket.next.join(' and ') + ' can start.' : '.') : 'The last run ended: ' + stopped.outcome.toLowerCase() + '.'),
        stopped.why && text(stopped.why, 'small')],
      main: [can(ticket, 'run') && go(kind === 'limit' ? 'Go on or hand over' : stopped.approved ? 'Finish it' : 'Go on', route, { className: 'button primary' })],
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
  if (ticket.loose) {
    const { count: n } = ticket.loose, chosen = offered(ticket);
    const settle = (only, props) => act({ action: 'split', id, ...only && { only } }, props);
    return {
      head: 'No tickets were made', tone: 'warn', words: 'Approved, without its tickets',
      body: [text(n ? 'This plan is finished, but ' + count(n, 'ticket') + ' it proposes ' + (n === 1 ? 'is' : 'are') + ' not on the board.' : 'This plan was to list tickets, and its file has none. An agent can read what it left and propose them for you to approve.'), chosen.blocked && el('p', { className: 'warn', role: 'status' }, chosen.blocked)],
      main: can(ticket, 'split') ? [button('None are needed', () => ask({ title: 'No tickets for ' + id + '?', label: 'None are needed', note: 'The board stops asking about this plan. Nothing else changes.', submit: () => send({ action: 'split', id, only: [] }) }), { key: 'none' }),
        n ? button('Create ' + count(chosen.keys.length, 'ticket'), settle(chosen.only), { className: 'primary', disabled: app.busy || Boolean(chosen.blocked) || !chosen.keys.length, key: 'split' })
          : button('Have an agent list them', settle(undefined, ({ id: made }) => made && navigate('ticket/' + enc(made))), { className: 'primary', disabled: app.busy, key: 'split' })] : [],
    };
  }
  if (closed(ticket)) return { head: null, tone: 'good', words: ticket.version ? 'Released in ' + ticket.version : 'Finished', body: [], main: [] };
  if (can(ticket, 'run')) return { head: null, tone: 'info', words: 'Ready to start', body: [], main: [go({ plan: 'Start planning', design: 'Draw it', build: 'Build it' }[ticket.mode], route, { className: 'button primary' })] };
  const why = ticket.waitingOn.length ? 'It waits for ' + ticket.waitingOn.join(', ') + '.' : ticket.missingDesigns.length ? 'It needs its design first: ' + ticket.missingDesigns.join(', ') + '.' : null;
  const design = can(ticket, 'design') && ticket.missingDesigns.length > 0;
  return {
    head: why && 'Not ready yet', words: why ? 'Not ready yet' : app.today.statuses.find((one) => one.id === ticket.status)?.label, tone: 'info',
    body: [why && text(why), design && ticket.waitingOn.length > 0 && text('It also needs its design: ' + ticket.missingDesigns.join(', ') + '.')],
    main: [design && button('Make its design', () => askDesign(ticket), { className: 'primary', key: 'design' })],
  };
}
const closed = (ticket) => ticket.group === 'finished' || ticket.group === 'against';

/** The files of one kind: pictures as themselves, the rest as rows. */
function thumbs(ticket, files, key, width) {
  const name = (file) => file.path.split('/').at(file.path.endsWith('/') ? -2 : -1), what = (file) => !ticket.draws && file.what;
  const pictures = files.filter((file) => file.kind === 'image' && file.url), others = files.filter((file) => !pictures.includes(file));
  return [
    pictures.length > 0 && el('div', { className: 'pair' }, pictures.map((file) => el('a', { className: 'button stack', href: '#/' + fileRoute(ticket.id, file), key: key + file.path },
      picture(file, width), el('span', null, name(file)), what(file) && el('span', { className: 'dim small' }, what(file)), file.problem && el('span', { className: 'small warn' }, 'Missing')))),
    others.length > 0 && list(others.map((file) => openRow(name(file), [what(file), file.problem && el('span', { className: 'warn' }, what(file) ? ', missing' : 'Missing')], fileRoute(ticket.id, file), { key: key + file.path }))),
  ];
}

/** A design is reviewed by looking at it, so its pictures are side by side. */
function drawn(ticket) {
  const { files } = kept()[ticket.id] || {};
  const found = Array.isArray(files) ? files.filter((one) => one.group === 'review' && !one.problem) : [];
  const pictures = found.filter((one) => one.kind === 'image' && one.url), others = found.filter((one) => !pictures.includes(one));
  if (!found.length) return false;
  return part('The design', pictures.length > 0 && el('div', { className: 'pictures' }, pictures.map((one) => el('a', { href: '#/' + fileRoute(ticket.id, one), key: 'show:' + one.path }, picture(one),
    el('strong', null, one.path.split('/').at(-1)), one.what && el('span', { className: 'small' }, one.what)))),
  others.length > 0 && list(others.map((one) => openRow(one.path.split('/').at(one.path.endsWith('/') ? -2 : -1), one.what, fileRoute(ticket.id, one)))));
}

/** The lines a change adds and removes, in their colours. */
const changedLines = (file) => lineCounts(file).split(', ').map((words, at) => [at > 0 && ', ', el('span', { className: words.endsWith('removed') ? 'bad' : words.endsWith('added') ? 'good' : '' }, words)]);

const LINKS = { plan: 'From the plan', design: 'Its design', needs: 'Waits for', builds: 'Built from this design', made: 'Tickets from this plan', unlocks: 'Waiting for this one' };
/** Every ticket this one hangs together with, by how, with where each stands. */
function linked(ticket) {
  const kinds = Object.keys(LINKS).filter((kind) => ticket.links.some((one) => one.kind === kind));
  // A plan's own list shows what was made from it.
  const shown = kinds.filter((kind) => kind !== 'made' || !ticket.proposes?.length);
  return part('Linked tickets', shown.length > 0 && el('div', { className: 'card' }, shown.map((kind) => el('div', { className: 'links' }, el('h3', null, LINKS[kind]),
    ticket.links.filter((one) => one.kind === kind).map((one) => el('a', { className: 'open', href: '#/ticket/' + enc(one.id), key: 'link:' + one.id }, el('span', { className: 'grow' }, el('strong', null, one.title), el('span', { className: 'dim small' }, one.id)),
      chip(one.row)))))));
}

/** What to look at, and apart from that the changed files, which can be many. */
function filesParts(ticket) {
  const { files, changes } = kept()[ticket.id] || {};
  const group = (name, heading) => {
    const found = Array.isArray(files) ? files.filter((one) => one.group === name) : [];
    // Those of a design have a part of their own.
    if (name === 'review' && ticket.draws && drawn(ticket)) return false;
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
    changed.length > 0 && fold({ key: 'changed:' + ticket.id, title: 'What changed', note: count(changed.length, 'file'), open: changed.length <= 6 }, list(changed.map((file) => openRow(file.path, changedLines(file), fileRoute(ticket.id, file))))),
  ] };
}

/** The agent and what it has spent, as a list. */
function runFacts(ticket) {
  const { recommended: by, spend, owner, attempts } = ticket, agent = by && !closed(ticket);
  const facts = [
    agent && ['Agent', agentName(owner || by.agent) + (owner && owner !== by.agent ? ', which holds the work so far' : ', ' + by.model)],
    agent && !(owner && owner !== by.agent) && by.effort && ['Effort', by.effort],
    ['Attempts', attempts ? String(attempts) : 'None yet'],
    attempts > 0 && ['Last', ticket.lastOutcome || 'Unknown'],
    spend.time && ['Agent time', spend.time], spend.cost && ['Cost', spend.cost], spend.tokens && ['Tokens', spend.tokens],
    ticket.lastAt && ['Started', [el('span', { since: ticket.lastAt }), ' ago']],
  ].filter(Boolean);
  return part('The run', el('dl', { className: 'run' }, facts.map(([name, value]) => el('div', null, el('dt', null, name), el('dd', null, value)))),
    agent && by.why && !(owner && owner !== by.agent) && dim('Why this agent: ' + by.why));
}

function more(ticket) {
  const { id } = ticket;
  const actions = [
    can(ticket, 'edit') && go('Edit', 'new?edit=' + enc(id)),
    ticket.draft && can(ticket, 'edit') && go('Redraft', 'new?redraft=' + enc(id)),
    can(ticket, 'recommend') && button('Agent', () => askAgent(ticket), { key: 'agent' }),
    can(ticket, 'design') && !ticket.missingDesigns.length && button(ticket.designed ? 'Redo the design' : 'Design it first', () => askDesign(ticket), { key: 'design' }),
    can(ticket, 'note') && button('Add note', () => askWords(ticket), { key: 'note' }),
    can(ticket, 'note') && button('Add a file', () => askFile(ticket), { key: 'file' }),
    can(ticket, 'move') && button('Move', () => askMove(ticket), { key: 'move' }),
  ].filter(Boolean);
  return actions.length > 0 && part('More', el('div', { className: 'pair' }, actions));
}

export function render({ data: ticket, params }) {
  const { id, mode } = ticket;
  const now = asked(ticket), main = now.main.filter(Boolean), beside = wide();
  const { look, changed } = filesParts(ticket), reviewing = ticket.needs?.kind === 'approve' || ticket.needs?.kind === 'merge';
  const steps = ticket.group !== 'against' && track(ticket.loose ? 4 : ticket.step, now.tone, now.words, mode);
  if (steps) steps.classList.add('full');
  const kind = stand(ticket)[1];
  const action = (now.head || main.length > 0) && el('section', { className: 'action s-' + (kind === 'work' ? 'start' : kind) }, el('h2', null, now.head || now.words), ...now.body.filter(Boolean), beside && main.length > 0 && el('div', { className: 'stack' }, [...main].reverse()));
  const plan = pickProposals(ticket) && proposals(ticket);
  const body = [
    params.from === 'today' ? back('Today', 'today') : back('Tickets', 'tickets'),
    el('div', { className: 'stack' }, el('h1', null, ticket.title), el('div', { className: 'bar' }, chip(ticket), typeTag(ticket), dim([id, ticket.priority, ticket.epic].filter(Boolean).join(', '))), steps),
    !beside && action,
    el('div', { className: 'sides' },
      el('div', null,
        ticket.draws && drawn(ticket), plan,
        // Work to review is looked at first; what was asked for is behind it.
        reviewing && look, ...about(ticket), !reviewing && look, changed),
      el('div', null,
        beside && action,
        linked(ticket),
        runFacts(ticket),
        ticket.notes.length > 0 && fold({ key: 'notes:' + id, title: 'Notes', note: count(ticket.notes.length, 'note'), peek: ticket.notes.at(-1).text, open: isShort(ticket.notes.map((note) => note.text).join('')) }, list(ticket.notes.map((note) => el('div', null, dim(note.date), prose(note.text))))),
        ticket.source && !ticket.draft && part('Source', web(ticket.source) ? bar(outside('Open the source', ticket.source, { className: 'button' })) : text(ticket.source)),
        more(ticket))),
  ];
  if (beside) return { body, foot: [] };
  // What is asked is at the top of the page, which may be far from here.
  const box = action && action.querySelector('textarea');
  const answer = !main.length && box && button('Answer', () => { const found = document.querySelector('#screen textarea'); found?.scrollIntoView({ block: 'center' }); found?.focus({ preventScroll: true }); }, { className: 'primary', key: 'to-answer' });
  const files = main.length < 2 && ticket.review.length > 0 && go('See the files', 'files/' + enc(id));
  return { body, foot: [files, ...main.slice(-2), answer].filter(Boolean) };
}
