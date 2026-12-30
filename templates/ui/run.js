/** One run: how far it is, what it says, and what to do when it has ended. */
import { act, agentName, app, ask, back, bar, button, canAct, can, card, checkMeter, clock, dim, el, go, icon, link, list, navigate, openRow, part, read, redraw, remember, send, tag, text, track, waitText } from './core.js';
import { liveButtons, questionBox, stopRun, stopJob } from './today.js';
import { drafted, glance, jobTitle, readable, STATES, tail } from './glance.js';

export const title = 'Run';
export const tab = 'runs';
export const live = true;
export const needsRows = true;

const going = (job) => job?.state === 'running' || job?.state === 'stopping';
/** The job of this address: by its number, or the newest that holds this ticket. */
function jobAt(id) {
  if (/^\d+$/.test(id)) return app.today.jobs.find((job) => job.id === Number(id));
  const holding = app.today.jobs.filter((job) => job.kind === 'run' && job.ids.includes(id)).sort((a, b) => b.id - a.id);
  return holding.find(going) ?? holding[0];
}

const last = {};
export async function load({ id = '' }) {
  const job = jobAt(id);
  if (!job) return { id: null, output: '' };
  // An ended job says nothing new.
  if (last.id === job.id && last.startedAt === job.startedAt && last.ended) return { id: job.id, output: last.output };
  try {
    const same = last.id === job.id && last.startedAt === job.startedAt;
    const answer = await read('/api/output?id=' + job.id, { have: same ? last.mark : undefined });
    const output = answer.same ? last.output : answer.data.text;
    Object.assign(last, { id: job.id, startedAt: job.startedAt, mark: answer.same ? last.mark : answer.mark, output, ended: !going(job) });
    return { id: job.id, output };
  } catch (error) {
    if (error.status === 404) return { id: null, output: '' };
    throw error;
  }
}

const view = () => remember('run', { full: false, more: 0 });
const PAGE = 300;

/** A box that scrolls by itself, and starts at its end. */
function box(name, node) {
  Object.assign(node, { tabIndex: 0 });
  node.dataset.scroll = name;
  node.setAttribute('aria-label', 'Output');
  node.classList.add('output');
  if (!document.querySelector('[data-scroll="' + name + '"]')) setTimeout(() => { node.scrollTop = node.scrollHeight; });
  return node;
}
const earlier = (hidden) => hidden > 0 && button('Show ' + Math.min(PAGE, hidden) + ' earlier of ' + hidden, () => { view().more += PAGE; redraw(); }, { key: 'earlier' });
const MARKS = { good: ['check', 'good', 'Passed: '], bad: ['bad', 'bad', 'Failed: '], warn: ['warn', 'warn', 'Needs a look: '] };

function glanceBox(output, job) {
  const rows = glance(output), limit = PAGE / 2 + view().more;
  if (!rows.length) return card(dim('Nothing to tell yet. The full output has every line.'));
  return [earlier(Math.max(0, rows.length - limit)), box('glance:' + job.id, el('div', { className: 'card' }, rows.slice(-limit).map(({ id, at, tone, words }) => {
    const [mark, color, said] = MARKS[tone] ?? [];
    return el('div', { className: 'checked' }, at && dim(clock(at)), el('div', { className: 'grow' }, el('p', { className: 'text ' + (tone === 'head' || mark ? color ?? '' : '') },
      mark && icon(mark), mark && el('span', { className: 'hide' }, said), job.ids.length !== 1 && id && el('strong', null, id + '  '), tone === 'head' ? el('strong', null, readable(words)) : readable(words))));
  })))];
}
function fullBox(output, job) {
  const { hidden, text: shown } = tail(output, PAGE + view().more);
  return [earlier(hidden), box('full:' + job.id, el('pre', { className: 'text' }, readable(shown) || 'No output yet.'))];
}
function output(data, job) {
  if (job.kind !== 'run') return part('Output', fullBox(data.output, job), dim(job.command));
  const full = view().full;
  const choice = (label, value) => button(label, () => { view().full = value; view().more = 0; redraw(); }, { ariaPressed: String(full === value), key: 'show:' + label });
  return part('What happened', el('div', { className: 'choice', role: 'group', ariaLabel: 'How much to show' }, choice('At a glance', false), choice('Full output', true)),
    full ? fullBox(data.output, job) : glanceBox(data.output, job), dim(job.command));
}

function ending(git) {
  const { mode, main, push } = git;
  if (mode === 'merge') return 'If the checks pass, the work is merged into ' + main + (push ? ' and pushed, with nobody asked first.' : ', with nobody asked first.');
  return mode === 'pr' ? 'If the checks pass, a pull request is opened for you to merge.' : 'If the checks pass, the work waits on its branch for you.';
}
/** How far one ticket's run is, from its status file. */
function progress(run, today) {
  if (run.state === 'dead') return card(el('div', { className: 'bar' }, tag('Broke off', 'bad')), text('It ended without a word during: ' + run.phase + '. The work so far is kept.'));
  if (run.waits) return card(el('div', { className: 'bar' }, tag('Waits for ' + run.waits.id, 'wait')), text(waitText(run)));
  const checks = run.gate || /gate|check/.test(run.phase);
  return [
    track(checks ? 3 : 2, run.question ? 'warn' : 'info', run.question ? 'Waits for your answer' : run.gate ? 'Running the checks' : checks ? run.phase : 'Building'),
    run.question && card(el('div', { className: 'bar' }, tag('Question', 'ask', 'ask')), ...questionBox(run)),
    card(dim(agentName(run.provider) + ' ' + run.model + ', ', el('span', { since: run.startedAt })),
      !run.gate && text(run.activity || run.phase), run.gate && checkMeter(run.gate), dim(ending(today.git)), liveButtons(run)),
  ];
}

const ENDED = {
  finished: 'It finished.', 'needs you': 'It stopped because it needs you.', 'budget reached': 'It stopped at the budget. Build again with a higher budget to go on.',
  stopped: 'You stopped it. The work so far is kept.', failed: 'It ended with an error. The last lines of the output say why.',
};
const WAITS = { answer: 'waits for your answer', approve: 'waits for your review', merge: 'finished, ready to merge' };
const standing = (row) => WAITS[row?.needs] ?? app.today.statuses.find((status) => status.id === row?.status)?.label ?? 'no longer a ticket';
/** The one next step for a ticket after its run. */
function next(row) {
  if (!row) return null;
  if (row.needs === 'answer') return go(row.plan ? 'Read the plan' : 'Answer the question', 'ticket/' + row.id, { className: 'button primary' });
  if (row.needs === 'approve') return go('Review the files', 'files/' + row.id, { className: 'button primary' });
  if (row.needs === 'merge') return go('Review and merge', 'ticket/' + row.id, { className: 'button primary' });
  return canAct() && can(row, 'run') && go('Build again', 'build?ids=' + row.id, { className: 'button primary' });
}
function ended(job, data, rows) {
  const [label, tone] = STATES[job.state];
  const written = job.kind === 'draft' && job.state === 'finished' ? drafted(data.output) : null;
  const one = job.ids.length === 1 ? rows.get(job.ids[0]) : null;
  return card(el('div', { className: 'bar' }, tag(label, tone)),
    text(job.kind === 'run' ? ENDED[job.state] : job.state === 'finished' ? 'It finished.' : job.state === 'stopped' ? 'You stopped it.' : 'It did not work. The output says why.'),
    job.last && job.state !== 'finished' && dim(job.last),
    bar(written && go('Read the draft, ' + written, 'ticket/' + written, { className: 'button primary' }), next(one), one && go('Open the ticket', 'ticket/' + one.id),
      canAct() && button('Dismiss', act({ action: 'dismiss', job: job.id }, () => navigate('runs')), { key: 'dismiss', disabled: app.busy })),
    job.ids.length > 1 && list(job.ids.map((id) => openRow(rows.get(id)?.title ?? id, id + ', ' + standing(rows.get(id)), 'ticket/' + id))));
}

const handOver = (job, ticket) => ask({
  title: 'Hand ' + ticket + ' over?', label: 'Stop and choose the agent', danger: true,
  note: 'The run is stopped first. The work so far is kept, and the agent you choose goes on from there.',
  submit: async () => { await send({ action: 'stop', job: job.id }); navigate('build?ids=' + ticket + '&hand=1'); },
});

export function render({ today, rows, data, params }) {
  const id = params.id ?? '', numbered = /^\d+$/.test(id), job = jobAt(id);
  const toRuns = back('Runs', 'runs');
  if (numbered && (!job || (data.id === null && !going(job)))) {
    return [toRuns, el('h1', null, 'This run is no longer listed'), card(text('The board forgets its runs when it restarts. What a run did is on its ticket.'), bar(go('See the runs', 'runs', { className: 'button primary' })))];
  }
  const tickets = job ? job.ids : [id];
  const runs = today.runs.filter((run) => (tickets.length ? tickets.includes(run.ticket) : run.state === 'running'));
  const one = tickets.length === 1 ? tickets[0] : null, row = one && rows.get(one);
  const head = [toRuns,
    one && dim(one + (row?.epic ? ', ' + row.epic : '')),
    el('h1', null, row?.title ?? (job ? jobTitle(job) : id))];
  if (!job) {
    const run = runs[0], queue = today.jobs.find((other) => going(other) && other.kind === 'run' && !other.ids.length);
    return [...head,
      run ? progress(run, today) : card(text(row ? 'Nothing is building ' + id + ' right now.' : 'There is no run or ticket called ' + id + '.'), bar(row && next(row), row && go('Open the ticket', 'ticket/' + id), go('See the runs', 'runs'))),
      run && card(text(queue ? 'The queue is running, and may be building this.' : 'This run was started somewhere else, such as in a terminal, so its output is not here.'), bar(queue && go('Open the queue', 'run/' + queue.id), row && go('Open the ticket', 'ticket/' + id), canAct() && run.state === 'running' && !run.waits && button('Stop', () => stopRun(run), { className: 'danger', key: 'stop', disabled: app.busy })))];
  }
  const running = going(job);
  const body = [...head,
    running && job.state === 'stopping' && el('div', { className: 'banner warn' }, 'Stopping. The work so far is kept.'),
    running && job.kind === 'run' && (one ? (runs[0] ? progress(runs[0], today) : card(text(data.output ? 'Between two steps. What happened is below.' : 'Starting.'), dim(ending(today.git))))
      : [dim('Started ', el('span', { since: job.startedAt }), ' ago'), runs.length ? runs.map((run) => card(el('h3', null, link(run.title || run.ticket, 'ticket/' + run.ticket)), progress(run, today))) : card(text('Starting.'))]),
    running && job.kind !== 'run' && card(el('div', { className: 'bar' }, tag(...STATES[job.state])), dim('Started ', el('span', { since: job.startedAt }), ' ago')),
    !running && ended(job, data, rows),
    data.id === job.id && output(data, job),
    running && job.kind === 'run' && part('If it gets stuck', dim('Stopping keeps the work. Another agent can go on from there.'))];
  const foot = running && job.state === 'running' && canAct() ? [
    job.kind === 'run' && one && today.agents.length > 1 && button('Hand over', () => handOver(job, one), { key: 'hand', disabled: app.busy }),
    button('Stop', () => stopJob(job), { className: 'danger', key: 'stop', disabled: app.busy }),
  ].filter(Boolean) : [];
  return { body, foot };
}
