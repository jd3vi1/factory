/** The first screen: what needs you, what happens now, and what was finished. */
import { agentName, app, ask, bar, button, canAct, can, card, checked, checkMeter, clear, count, dim, el, field, go, link, list, openRow, outbox, part, send, sendWords, tag, text, toast, track, unsend, valueOf } from './core.js';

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
  const sendIt = async () => {
    const value = valueOf(key);
    if (!value) return toast('Write an answer first.');
    try {
      const sent = await sendWords('answer', ticket.id, value);
      clear(key);
      if (sent) toast('Answered ' + ticket.id + '. ', go('Build it', 'build?ids=' + ticket.id));
    } catch (error) { toast(error.message); }
  };
  return [field({ key, label: 'Your answer', type: 'textarea', rows: 2 }), bar(button('Send the answer', sendIt, { className: 'primary', disabled: app.busy, key: 'send:' + ticket.id }))];
}

function need(ticket) {
  const { id, needs, stopped } = ticket;
  const kind = needs ? needs.kind : stopped.kind;
  const [label, tone] = kind === 'answer' && ticket.planText ? ['Plan to approve', 'warn'] : KINDS[kind];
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
  return card(el('div', { className: 'bar' }, tag(label, tone), dim(id, ticket.at && [', ', el('span', { since: ticket.at }), ' ago'])), el('h3', null, link(ticket.title, 'ticket/' + id)), ...body);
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

export function render({ today }) {
  const { counts, needs, drafts, next, runs, recent, unreleased, questions = [] } = today;
  const going = runs.filter((run) => run.state === 'running');
  const asked = questions.length + needs.length + (drafts.length ? 1 : 0);
  return [
    el('h1', null, asked ? count(asked, 'thing') + (asked === 1 ? ' needs you.' : ' need you.') : 'Nothing needs you.', ' ', counts.building ? count(counts.building, 'ticket') + (counts.building === 1 ? ' is' : ' are') + ' being built.' : 'Nothing is being built.'),
    today.problem && el('div', { className: 'banner warn' }, text(today.problem)),
    el('div', { className: 'sides' },
      el('div', null,
        part('Needs you', questions.map(asking), needs.map(need), drafts.length > 0 && card(el('div', { className: 'bar' }, tag(count(drafts.length, 'draft'), 'info')), text('Read them, then accept what should be built.'), list(drafts.slice(0, 5).map((one) => openRow(one.title, one.id, 'ticket/' + one.id))))),
        part('Up next', next.length > 0 && list(next.map((one) => el('div', { className: 'bar' }, el('span', { className: 'grow' }, link(one.title, 'ticket/' + one.id, { className: 'title' }), dim([one.id, one.priority, one.waitingOn.length ? 'waits for ' + one.waitingOn.join(', ') : one.noDesign ? 'needs its design first' : agentName(one.agent)].join(', '))), can(one, 'run') && go('Build', 'build?ids=' + one.id, { aria: 'Build ' + one.id })))),
          counts.next > next.length && link('All ' + counts.next, 'tickets')),
        !counts.needs && !counts.next && !counts.building && !counts.later && card(text('There are no open tickets.'), bar(go('Write the first one', 'new', { className: 'button primary' })))),
      el('div', null,
        part('Happening now', runs.map((run) => runCard(run, jobOf(run))), !going.length && !runs.length && dim('Nothing runs right now.')),
        part('Ready to release', unreleased.length > 0 && list([openRow(count(unreleased.length, 'finished ticket') + ' not released yet', unreleased.slice(0, 2).map((one) => one.title).join(', '), 'project')])),
        part('Since yesterday', recent.length > 0 && list(recent.map((one) => checked(true, link(one.title, 'ticket/' + one.id), dim(one.version ? 'Released in ' + one.version : 'Finished'))))),
        today.unattended && dim(today.unattended))),
  ];
}
