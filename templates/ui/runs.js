/** What runs now, what ran since the board started, and the way to build the queue. */
import { act, app, bar, button, canAct, card, dim, el, go, part, tag, text } from './core.js';
import { jobTitle, STATES } from './glance.js';
import { jobOf, runCard, stopJob } from './today.js';

export const title = 'Runs';

const going = (job) => job.state === 'running' || job.state === 'stopping';

function jobCard(job) {
  const [label, tone] = STATES[job.state];
  return card(el('div', { className: 'bar' }, tag(label, tone), dim('Started ', el('span', { since: job.startedAt }), ' ago')),
    el('h3', null, jobTitle(job)),
    job.ids.length > 1 && dim(job.ids.join(', ')),
    job.last && text(job.last, 'clamp small'),
    bar(go('Open', 'run/' + job.id, { aria: 'Open: ' + jobTitle(job) }),
      canAct() && job.state === 'running' && button(job.ids.length === 1 ? 'Stop' : 'Stop all', () => stopJob(job), { className: 'danger', key: 'stop:' + job.id, disabled: app.busy }),
      canAct() && !going(job) && button('Dismiss', act({ action: 'dismiss', job: job.id }), { key: 'dismiss:' + job.id, aria: 'Dismiss: ' + jobTitle(job), disabled: app.busy })));
}

export function render({ today }) {
  // A job of one ticket is told by its run's card; a job of several keeps its own, with the button that stops them all.
  const own = (run) => { const job = run.state === 'running' ? jobOf(run) : null; return job?.ids.length === 1 ? job : undefined; };
  const shown = new Set(today.runs.map((run) => own(run)?.id));
  const jobs = [...today.jobs].sort((a, b) => b.id - a.id).filter((job) => !shown.has(job.id));
  const now = jobs.filter(going), ended = jobs.filter((job) => !going(job));
  const nothing = !today.runs.length && !jobs.length && !today.kept.length;
  return {
    body: [
      el('h1', null, 'Runs'),
      today.problem && el('div', { className: 'banner warn' }, text(today.problem)),
      nothing && card(text('Nothing runs right now, and nothing has run since the board started.'), dim('A run you start shows here while it works, and stays until you dismiss it.')),
      part('Could not start yet', today.kept.map((one) => card(el('div', { className: 'bar' }, tag('Tried again by itself', 'warn'), dim('Asked for ', el('span', { since: one.since }), ' ago, tried ' + (one.tries === 1 ? 'once' : one.tries + ' times'))),
        el('h3', null, one.id), one.why && text(one.why),
        canAct() && bar(button('Stop trying', act({ action: 'forget', id: one.id }), { key: 'forget:' + one.id, disabled: app.busy }))))),
      part('Going now', today.runs.map((run) => runCard(run, own(run))), now.map(jobCard)),
      part('Ended', ended.map(jobCard)),
      today.unattended && dim(today.unattended),
    ],
    foot: canAct() ? [go('Build the queue', 'build', { className: 'button primary' })] : [],
  };
}
