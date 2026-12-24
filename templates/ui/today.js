/** The first screen: what needs you, what happens now, and what was finished. */
import { agentName, app, ask, bar, button, canAct, can, card, checked, checkMeter, clear, count, dim, el, field, go, goOn, isWide, link, list, openRow, outbox, part, send, sendWords, tag, text, toast, track, unsend, valueOf } from './core.js';

export const title = 'Today';

const KINDS = { answer: ['Question', 'warn'], approve: ['Ready to review', 'warn'], merge: ['Finished', 'good'], limit: ['Out of usage', 'warn'], answered: ['Ready to go on', 'good'], stopped: ['Stopped', 'bad'] };
const until = (seconds) => 'It can go on at ' + new Date(seconds * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '.';

/** The answer box, also used on the ticket's own screen. */
export function answerBox(ticket) {
  const key = 'answer:' + ticket.id, waiting = outbox().find((one) => one.id === ticket.id);
  if (waiting) {
    return [tag(waiting.problem ? 'Not sent' : 'Waiting to send', waiting.problem ? 'bad' : 'info'), text(waiting.text), dim(waiting.problem || 'Kept on this device. It is sent when you are back online.'),
      bar(button('Change', () => { unsend(waiting.id); const box = [...document.querySelectorAll('textarea')].find((one) => one.dataset.key === key); if (box) { box.value = waiting.text; box.dispatchEvent(new Event('input', { bubbles: true })); box.focus(); } }), button('Do not send', () => unsend(waiting.id)))];
  }
  if (app.today.readOnly || !ticket.can.includes('answer')) return [];
  const sendIt = async (start) => {
    const value = valueOf(key);
    if (!value) return toast('Write an answer first.');
    const deliver = async () => {
      const sent = await sendWords('answer', ticket.id, value, { start });
      clear(key);
      if (!sent) return;
      const problem = start && await goOn(ticket.id);
      toast(problem ? 'Your answer is kept, but nothing was started: ' + problem : 'Answered ' + ticket.id + (start ? ', and building it. ' : '. '), !start && go('Build it', 'build?ids=' + ticket.id));
    };
    // Merging with nobody asked cannot be undone from here.
    if (start && app.today.git.mode === 'merge') return ask({ title: 'Answer and build ' + ticket.id + '?', label: 'Answer and build', note: 'When the checks pass, the work is merged into ' + app.today.git.main + ' with nobody asked first.', submit: deliver });
    try { await deliver(); } catch (error) { toast(error.message); }
  };
  return [field({ key, label: 'Your answer', type: 'textarea', rows: 2 }), bar(button('Answer and build', () => sendIt(true), { className: 'primary', disabled: app.busy || Boolean(app.today.problem), key: 'send:' + ticket.id }), button('Only answer', () => sendIt(false), { disabled: app.busy, key: 'only:' + ticket.id }))];
}

const kindOf = ({ needs, stopped, planText }) => (needs?.kind === 'answer' && planText ? ['Plan to approve', 'warn'] : KINDS[needs ? needs.kind : stopped.kind]);
function need(ticket) {
  const { id, needs, stopped } = ticket;
  const kind = needs ? needs.kind : stopped.kind;
  const [label, tone] = kindOf(ticket);
  const open = (words, props) => go(words, 'ticket/' + id, props);
  let body;
  if (kind === 'answer') {
    body = ticket.planText ? [text(needs.question, 'clamp'), bar(open('Read the plan', { className: 'button primary' }))] : [text(needs.question), ...answerBox(ticket)];
  } else if (kind === 'approve') body = [track(4, 'warn', 'Built, and waits for your review'), needs.question !== 'Waits for your approval.' && text(needs.question, 'clamp'), bar(go('Review', 'files/' + id, { className: 'button primary' }), open('Open the ticket'))];
  else if (kind === 'merge') body = [track(4, 'good', 'Built, and the checks passed'), bar(go('Review and merge', 'ticket/' + id, { className: 'button primary' }), go('See the files', 'files/' + id))];
  else {
    body = [text(kind === 'limit' ? agentName(stopped.agent) + ' ran out of usage. ' + (stopped.resetsAt && stopped.resetsAt * 1000 > Date.now() ? until(stopped.resetsAt) : 'The limit has reset.')
      : kind === 'answered' ? 'You have dealt with it. Build it to go on.' : stopped.why || 'The last run ended: ' + stopped.outcome.toLowerCase() + '.', 'clamp'),
    bar(can(ticket, 'run') && go(kind === 'limit' ? 'Go on or hand over' : 'Go on', 'build?ids=' + id, { className: 'button primary' }), open('Open the ticket'))];
  }
  const facts = [['Model', ticket.lastAgent || ticket.model], ['Attempts', ticket.attempts + (ticket.lastOutcome ? ', last: ' + ticket.lastOutcome.toLowerCase() : '')], ['Cost', ticket.cost], ['Branch', ticket.branch]].filter(([, value]) => value);
  return card(el('div', { className: 'bar' }, tag(label, tone), dim(id, ', ', ticket.priority, ticket.at && [', ', el('span', { since: ticket.at }), ' ago'])), el('h2', null, link(ticket.title, 'ticket/' + id, { className: 'title' })), ...body,
    el('dl', { className: 'facts' }, facts.map(([name, value]) => el('div', null, el('dt', null, name), el('dd', null, value)))));
}

/** Asks before it stops something the board started. */
export const stopJob = (job) => ask({
  title: 'Stop this run?', label: 'Stop', danger: true,
  note: job.kind === 'run' ? 'The work so far is kept. You can build again later, with this agent or another.' : 'What it has done so far stays. Nothing is undone.',
  submit: () => send({ action: 'stop', job: job.id }),
});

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

const asking = (run) => card(el('div', { className: 'bar' }, tag('Question', 'warn'), dim(run.ticket + ', asked ', el('span', { since: run.question.askedAt }), ' ago')),
  el('h3', null, link(run.title || run.ticket, 'ticket/' + run.ticket)), ...questionBox(run));

/** What a run does now, also used on the runs screen. */
export function runCard(run, job) {
  const dead = run.state === 'dead', checks = run.gate || /gate|check/.test(run.phase);
  const asks = Boolean(run.question);
  return card(el('div', { className: 'bar' }, tag(dead ? 'Broke off' : asks ? 'Asks you' : checks ? 'Checking' : 'Building', dead ? 'bad' : asks ? 'warn' : 'info'), dim(run.ticket + ', ' + agentName(run.provider) + ', ', el('span', { since: run.startedAt }))),
    el('h3', null, link(run.title || run.ticket, 'ticket/' + run.ticket)),
    dead ? text('It ended without a word during: ' + run.phase + '. The work so far is kept.') : [track(checks ? 3 : 2, asks ? 'warn' : 'info', asks ? 'Waits for your answer' : run.gate ? 'Running the checks' : run.activity || run.phase), run.gate && checkMeter(run.gate)],
    bar(!dead && go('Watch', 'run/' + (job ? job.id : run.ticket)), !dead && job?.state === 'running' && canAct() && button('Stop', () => stopJob(job), { className: 'danger', disabled: app.busy }),
      dead && canAct() && go('Go on', 'build?ids=' + run.ticket, { className: 'button primary' })),
    liveButtons(run));
}
export const jobOf = (run) => app.today.jobs.find((job) => ['running', 'stopping'].includes(job.state) && job.ids.includes(run.ticket));

const enc = encodeURIComponent;
const draftBox = (draft) => card(el('div', { className: 'bar' }, tag('Draft', 'info'), dim(draft.id)), el('h2', null, link(draft.title, 'ticket/' + draft.id, { className: 'title' })),
  text(draft.imported ? 'Imported, so anyone may have written it. Read all of it before you accept it.' : 'Read it, then accept it if it should be built.'), bar(go('Read the draft', 'ticket/' + draft.id, { className: 'button primary' })));

/** Everything that waits for you, one line each: beside it, on a wide screen, the one that is open. */
function inbox(today, id) {
  const rows = [
    ...(today.questions || []).map((run) => ({ id: run.ticket, title: run.title || run.ticket, mark: ['Question', 'warn'], about: 'asked by its run', show: () => asking(run) })),
    ...today.needs.map((ticket) => ({ id: ticket.id, title: ticket.title, mark: kindOf(ticket), about: ticket.priority, at: ticket.at, show: () => need(ticket) })),
    ...today.drafts.map((draft) => ({ id: draft.id, title: draft.title, mark: ['Draft', 'info'], show: () => draftBox(draft) })),
  ];
  if (!rows.length) return null;
  const beside = isWide(), open = rows.find((one) => one.id === id) || rows[0];
  const lines = list(rows.map((one) => el('a', { className: 'open', href: '#/' + (beside ? 'today/' + enc(one.id) : 'ticket/' + enc(one.id) + '?from=today'), key: 'inbox:' + one.id, ariaCurrent: beside && one === open ? 'true' : null },
    el('span', { className: 'grow' }, el('strong', null, one.title), el('span', { className: 'dim small' }, one.id, one.about && ', ' + one.about, one.at && [', ', el('span', { since: one.at })])), tag(...one.mark))));
  return part('Needs you', beside ? el('div', { className: 'inbox' }, lines, el('div', { className: 'stay' }, open.show())) : lines);
}

export function render({ today, params }) {
  const { counts, needs, drafts, next, runs, recent, unreleased, questions = [] } = today;
  const strip = runs.filter((run) => !run.question && !(run.state === 'dead' && needs.some(({ id }) => id === run.ticket)));
  const asked = questions.length + needs.length + drafts.length;
  return [
    el('h1', null, asked ? count(asked, 'thing') + (asked === 1 ? ' needs you, ' : ' need you, ') : 'Nothing needs you, ', counts.building || 'nothing', ' being built'),
    today.problem && el('div', { className: 'banner warn' }, text(today.problem)),
    // What a run asks, and one that broke off, are in the list below.
    strip.length > 0 && el('div', { className: 'pair wide' }, strip.map((run) => runCard(run, jobOf(run)))),
    inbox(today, params.id),
    el('div', { className: 'sides' },
      el('div', null,
        part('Up next', next.length > 0 && list(next.map((one) => el('div', { className: 'bar' }, el('span', { className: 'grow' }, link(one.title, 'ticket/' + one.id, { className: 'title' }), dim([one.id, one.priority, one.waitingOn.length ? 'waits for ' + one.waitingOn.join(', ') : one.noDesign ? 'needs its design first' : agentName(one.agent)].join(', '))), can(one, 'run') && go('Build', 'build?ids=' + one.id, { aria: 'Build ' + one.id })))),
          next.length > 0 && bar(canAct() && go('Build the queue', 'build'), counts.next > next.length && link('All ' + counts.next, 'tickets'))),
        !counts.needs && !counts.next && !counts.building && !counts.later && card(text('There are no open tickets.'), bar(go('Write the first one', 'new', { className: 'button primary' })))),
      el('div', null,
        part('Ready to release', unreleased.length > 0 && list([openRow(count(unreleased.length, 'finished ticket') + ' not released yet', unreleased.slice(0, 2).map((one) => one.title).join(', '), 'project')])),
        part('Since yesterday', recent.length > 0 && list(recent.map((one) => checked(true, link(one.title, 'ticket/' + one.id), dim(one.version ? 'Released in ' + one.version : 'Finished'))))),
        today.unattended && dim(today.unattended))),
  ];
}
