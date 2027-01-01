/** The first screen: what needs you, what happens now, and what was finished. */
import { agentName, app, ask, bar, button, canAct, card, checked, checkMeter, chip, clear, count, dim, el, field, go, heldText, icon, isWide, link, list, navigate, openRow, part, send, stand, tag, tally, text, toast, typeTag, valueOf } from './core.js';

export const title = 'Today';

/** Asks before it stops something the board started. */
export const stopJob = (job) => ask({
  title: 'Stop this run?', label: 'Stop', danger: true,
  note: job.kind === 'run' ? 'The work so far is kept. You can build again later, with this agent or another.' : 'What it has done so far stays. Nothing is undone.',
  submit: () => send({ action: 'stop', job: job.id }),
});

/** The same for one ticket's run, whoever started it. */
export const stopRun = (run) => ask({
  title: 'Stop ' + run.ticket + '?', label: 'Stop', danger: true,
  note: 'The work so far is kept. Tickets built beside it go on, but a run that builds the queue in one checkout ends with this ticket.',
  submit: () => send({ action: 'stop-run', id: run.ticket }),
});

/** Gives a ticket that is being run to another agent: at once while it waits for a limit, else by stopping it first. */
export function handOver(run, job) {
  const { ticket } = run, others = app.today.agents.filter((one) => one.id !== run.provider);
  if (!run.limit?.handover) {
    return ask({
      title: 'Hand ' + ticket + ' over?', label: 'Stop and choose the agent', danger: true,
      note: 'The run is stopped first. The work so far is kept, and the agent you choose goes on from there.',
      submit: async () => { await send(job ? { action: 'stop', job: job.id } : { action: 'stop-run', id: ticket }); navigate('build?ids=' + ticket + '&hand=1'); },
    });
  }
  const of = (id) => others.find((one) => one.id === id), usual = (values) => [['', 'Its usual one'], ...values.map((one) => [one, one])];
  ask({
    title: 'Hand ' + ticket + ' over', label: 'Hand over',
    note: 'The same run goes on with the agent you choose, from the work done so far.',
    fields: [{ key: 'agent', label: 'Agent', options: others.map((one) => [one.id, one.name]), value: others[0].id },
      { key: 'model', label: 'Model', options: usual(others[0].models) }, { key: 'effort', label: 'Effort', options: usual(others[0].efforts) },
      { key: 'other', label: 'Or any other model', placeholder: 'provider/model', maxLength: 300, hint: 'OpenCode takes any model it is signed in to.' }],
    submit: ({ agent, model, effort, other }) => {
      const named = (agent === 'opencode' && other) || model;
      return send({ action: 'handover', id: ticket, agent, ...named && { model: named }, ...effort && { effort } });
    },
  });
  const input = (name) => document.querySelector('#dialog [data-key="' + name + '"]');
  const fit = () => {
    const { id, models, efforts } = of(input('agent').value);
    for (const [name, values] of [['model', models], ['effort', efforts]]) input(name).replaceChildren(...usual(values).map(([value, shown]) => el('option', { value }, shown)));
    input('other').closest('label').hidden = id !== 'opencode';
  };
  input('agent').onchange = fit;
  fit();
}
export const handButton = (run, job, props) => canAct() && run.state === 'running' && !run.waits && app.today.agents.length > 1 && (!job || job.state === 'running')
  && button('Hand over', () => handOver(run, job), { key: 'hand:' + run.ticket, disabled: app.busy, ...props });
const stopButton = (run, job) => canAct() && !run.waits && (!job || job.state === 'running')
  && button('Stop', () => (job ? stopJob(job) : stopRun(run)), { className: 'danger', key: 'stop:' + run.ticket, disabled: app.busy });

/**
 * Opens a run where it can be watched and typed to. The address holds a sign-in, so it is asked for at the press and
 * kept nowhere. The tab is opened by the press itself, or a browser takes it for a pop-up.
 */
export function liveButtons(run) {
  if (!run.live || run.state !== 'running' || !canAct()) return null;
  const open = async (to) => {
    const tab = to === 'web' ? window.open('', '_blank') : null;
    if (tab) { tab.opener = null; tab.document.title = 'Live view'; tab.document.body.textContent = 'Opening the live view.'; }
    try {
      const { address } = await send({ action: 'live-open', ticket: run.ticket, to }, { quiet: true });
      if (to === 'app') location.href = address;
      else if (tab) tab.location.replace(address);
      else toast('The new tab was blocked. Allow pop-ups for this board, then press again.');
    } catch (error) {
      tab?.close();
      toast(error.message);
    }
  };
  return bar(button('Open live view', () => open('web'), { key: 'live:' + run.ticket, disabled: app.busy }),
    button('Open in the OpenCode app', () => open('app'), { key: 'live-app:' + run.ticket, className: 'quiet', disabled: app.busy }));
}

/** What a run asks while it waits: its choices, or words of your own. Also used on the run's and the ticket's screen. */
export function questionBox(run) {
  const { question } = run;
  const key = 'live:' + run.ticket + ':' + question.id;
  if (!canAct()) return [text(question.text), question.options.length > 0 && list(question.options.map((one) => text(one.label)))];
  const reply = async (value) => {
    if (!value) return toast('Write an answer first.');
    try {
      await send({ action: 'live-answer', ticket: run.ticket, question: question.id, text: value });
      clear(key);
    } catch (error) { toast(error.message); }
  };
  return [text(question.text),
    question.options.length > 0 && el('div', { className: 'answers' }, question.options.map((one) =>
      button([el('span', null, one.label), one.description && el('span', { className: 'dim small' }, one.description)], () => reply(one.value), { key: key + ':' + one.value, disabled: app.busy }))),
    field({ key, label: question.options.length ? 'Or answer in your own words' : 'Your answer', type: 'textarea', rows: 2 }),
    bar(button('Send the answer', () => reply(valueOf(key)), { className: 'primary', key: 'send:' + key, disabled: app.busy })),
    dim('The run waits a while for this. After that it stops, and you answer on the ticket.')];
}

const asking = (run) => card(el('div', { className: 'bar' }, tag('Answer a question', 'ask', 'ask'), dim(run.ticket + ', asked ', el('span', { since: run.question.askedAt }), ' ago')),
  el('h3', null, link(run.title || run.ticket, 'ticket/' + run.ticket)), ...questionBox(run));

/** What a run does now, also used on the runs screen. */
export function runCard(run, job) {
  const dead = run.state === 'dead', checks = run.gate || (!run.waits && /gate|check/.test(run.phase));
  const asks = Boolean(run.question);
  return card(el('div', { className: 'bar' }, dead ? tag('Broke off', 'error', 'stop') : asks ? tag('Asks you', 'ask', 'ask') : chip({ live: true, waitsFor: run.waits?.id, heldUntil: run.limit?.resetsAt, checking: checks, mode: run.mode || 'build' }), dim(run.ticket + ', ' + agentName(run.provider) + ', ', el('span', { since: run.startedAt }))),
    el('h3', null, link(run.title || run.ticket, 'ticket/' + run.ticket)),
    dead ? text('It ended without a word during: ' + run.phase + '. The work so far is kept.') : [run.of > 0 && el('p', null, el('strong', null, run.met + ' of ' + run.of), ' criteria met'), asks ? text('Waits for your answer') : run.limit ? text(heldText(run)) : run.gate ? checkMeter(run.gate) : text(run.activity || run.phase, 'clamp small')],
    bar(!dead && go('Watch', 'run/' + (job ? job.id : run.ticket)), !dead && run.limit && handButton(run, job?.ids.length === 1 ? job : undefined), !dead && stopButton(run, job),
      dead && canAct() && go('Go on', 'build?ids=' + run.ticket, { className: 'button primary' })),
    liveButtons(run));
}
export const jobOf = (run) => app.today.jobs.find((job) => ['running', 'stopping'].includes(job.state) && job.ids.includes(run.ticket));

const until = (seconds) => 'It can go on at ' + new Date(seconds * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '.';
const NUMBERS = ['Nothing is', 'One decision is', 'Two decisions are', 'Three decisions are', 'Four decisions are', 'Five decisions are'];
const named = (ids) => ids.slice(0, 2).join(' and ') + (ids.length > 2 ? ' and ' + (ids.length - 2) + ' more' : '');
/** What a decision leads to, so that the list says why each one matters. */
function outcome({ needs, stopped, mode, next, unmade, planText }) {
  const lets = next.length ? 'lets ' + named(next) + ' start' : '';
  if (needs?.kind === 'approve') {
    if (mode === 'plan') return unmade ? 'Approving creates ' + count(unmade, 'ticket') + '.' : 'It lists no tickets yet, so approving it creates none.';
    return lets ? 'Approving ' + lets + (mode === 'design' ? ', built from this drawing.' : ' once it is released.') : 'Approving lets it be finished and released.';
  }
  if (needs?.kind === 'merge') return 'All checks passed. ' + (lets ? 'Merging ' + lets + '.' : 'Merging finishes it.');
  if (needs) return planText ? 'Read how it will be built, then say yes or what to do instead.' : needs.question;
  if (stopped.kind === 'limit') return agentName(stopped.agent) + ' ran out of usage. ' + (stopped.resetsAt && stopped.resetsAt * 1000 > Date.now() ? until(stopped.resetsAt) : 'The limit has reset.');
  return stopped.kind === 'answered' ? (stopped.approved ? 'You approved it. One last run ' : 'You have dealt with it. One more run ') + (lets ? 'finishes it and ' + lets + '.' : 'finishes it.') : stopped.why || 'The last run ended: ' + stopped.outcome.toLowerCase() + '.';
}
const PRESS = { answer: 'Answer', approve: 'Review', merge: 'Review and merge' };
/** One decision, the whole of it a link. The first is large. */
function decision(route, row, mark, title, [id, about], says, press, first) {
  const halt = !row.needs && { limit: 'limit', stopped: 'error' }[row.stopped?.kind], type = typeTag(row);
  return el('a', { className: 'open decision' + (first ? ' hero' : ''), href: '#/' + route + '?from=today', key: 'decide:' + route },
    el('span', { className: 'who' }, mark, el('span', { className: 'kind' }, type, el('span', { className: 'dim small' }, id)), about && el('span', { className: 'dim small' }, about)),
    el('span', { className: 'grow' }, el('strong', { className: 'name' }, title), el('span', { className: 'line clamp ' + (halt ? 'ink s-' + halt : 'dim') }, says)),
    el('span', { className: first ? 'button ' + (row.needs?.kind === 'merge' ? 'yes' : 'primary') : 'press' + (row.needs?.kind === 'merge' ? ' good' : '') }, press, icon('next')));
}

const looseEnd = ({ id, title, count: n }) => el('section', null, el('div', null, tag('Tickets not made', 'limit', 'clock')),
  el('p', null, 'You approved ', link(title, 'ticket/' + id, { className: 'title' }), ' (' + id + '), but ' + (n ? 'its ' + count(n, 'ticket') + ' ' + (n === 1 ? 'was' : 'were') : 'the tickets it was to list were') + ' never made.'),
  bar(go(n ? 'See the ' + count(n, 'ticket') : 'Settle it', 'ticket/' + id + '?from=today')));

/** Blocks a station shows at most; the number under them is always exact. */
const BLOCKS = 28;
const COLOURS = ['approve', 'ask', 'draft', 'merge', 'limit', 'error', 'start'];
/** The open tickets as blocks on a line, by where each one is. */
function factoryLine(line) {
  const stations = [['Waiting', 'for another ticket, a design or later', [['wait', line.waiting]]], ['Can start', 'nothing in the way', [['start', line.start]]],
    ['Building', line.building ? 'an agent at work' : 'no agent at work', [['work', line.building]]], ['Your turn', 'coloured by what each needs', COLOURS.map((one) => [one, line.yours[one] || 0])]];
  return el('ol', { className: 'belt', aria: 'Where the open tickets stand' }, stations.map(([name, about, kinds]) => {
    const n = kinds.reduce((sum, [, some]) => sum + some, 0), share = Math.min(1, BLOCKS / n);
    return el('li', null, el('span', { className: 'blocks', ariaHidden: 'true' }, kinds.flatMap(([kind, some]) => Array.from({ length: Math.ceil(some * share) }, () => el('span', { className: 's-' + kind })))),
      el('span', { className: 'station' }, el('strong', { className: 'num' }, String(n)), ' ', el('strong', null, name), el('span', { className: 'dim small' }, about)));
  }));
}

export function render({ today }) {
  const { counts, needs, drafts, next, runs, recent, unreleased, questions = [], loose = [], line } = today;
  const going = runs.filter((run) => !run.question && !(run.state === 'dead' && needs.some(({ id }) => id === run.ticket)));
  const { yours: asked, open } = tally(line);
  const decisions = [
    ...needs.map((one) => ['ticket/' + one.id, one, chip(one), one.title, [one.id + ', ' + one.priority, one.at && ['Waiting ', el('span', { since: one.at })]], outcome(one), one.needs && one.planText ? 'Read the plan' : PRESS[one.needs?.kind] || (one.stopped?.approved ? 'Finish it' : 'Go on')]),
    ...drafts.map((one) => ['ticket/' + one.id, one, tag('Draft to read', 'draft', 'draft'), one.title, [one.id], one.imported ? 'Imported, so anyone may have written it. Read all of it before you accept it.' : 'Accepting it lets it be built.', 'Read'])];
  return [
    el('div', null, el('h1', null, (NUMBERS[asked] || asked + ' decisions are') + ' waiting on you'), asked > 1 && el('p', { className: 'dim' }, 'Whatever frees the most work comes first.')),
    today.problem && el('div', { className: 'banner warn' }, text(today.problem)),
    open > 0 && factoryLine(line),
    !isWide() && loose.map(looseEnd),
    el('div', { className: 'sides' },
      el('div', null,
        ...questions.map((run) => ({ ...run, title: run.title || run.ticket })).map(asking),
        decisions.length > 0 && decision(...decisions[0], true),
        decisions.length > 1 && el('div', { className: 'decisions' }, list(decisions.slice(1).map((one) => decision(...one)))),
        !asked && !loose.length && card(text(counts.next || counts.building || counts.later ? 'You are up to date. What finishes or asks something shows up here.' : 'There are no open tickets.'),
          canAct() && bar(counts.next ? go('Build the queue', 'build', { className: 'button primary' }) : !counts.building && !counts.later && go('Write the first one', 'new', { className: 'button primary' })))),
      el('div', null,
        isWide() && loose.map(looseEnd),
        part('Building now', going.map((run) => runCard(run, jobOf(run)))),
        part('Up next', next.length > 0 && list(next.map((one) => { const [words, kind] = stand(one); return openRow(one.title, [one.id, ', ', el('span', { className: 'ink s-' + kind }, words)], 'ticket/' + one.id); })),
          next.length > 0 && bar(canAct() && asked > 0 && go('Build the queue', 'build'), counts.next > next.length && link('All ' + counts.next, 'tickets', { className: 'all' }))),
        part('Ready to release', unreleased.length > 0 && list([openRow(count(unreleased.length, 'finished ticket') + ' not released yet', unreleased.slice(0, 2).map((one) => one.title).join(', '), 'project')])),
        part('Since yesterday', recent.length > 0 && list(recent.map((one) => checked(true, link(one.title, 'ticket/' + one.id), dim(one.version ? 'Released in ' + one.version : 'Finished'))))),
        today.unattended && dim(today.unattended))),
  ];
}
