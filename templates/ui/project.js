/** Release and health: what waits for a release, whether the setup is sound, the agents, and the board itself. */
import { act, ago, app, ask, askRestart, askUpdate, bar, button, canAct, card, checked, clock, count, dim, el, list, mergeSteps, meter, navigate, openRow, part, read, redraw, remember, send, tag, text } from './core.js';

export const title = 'Project';

const state = () => remember('project', { agents: null, doctor: null, doctorAt: 0, errors: {}, busy: {}, note: '' });

/** The doctor and the agents' CLIs take a while: the rest of the screen does not wait for them. */
function fetchSlow(name, path) {
  const known = state();
  if (known.busy[name]) return;
  known.busy[name] = true;
  read(path).then(({ data }) => { known[name] = data; known.errors[name] = ''; if (name === 'doctor') known.doctorAt = Date.now(); },
    (error) => { known.errors[name] = error.message; }).finally(() => { known.busy[name] = false; redraw(); });
}
export async function load() {
  fetchSlow('agents', '/api/agents');
  if (Date.now() - state().doctorAt > 60000) fetchSlow('doctor', '/api/doctor');
  try { return (await read('/api/commands')).data; } catch { return {}; }
}

const job = (body) => act(body, (answer) => navigate('run/' + answer.job));
const start = async (body) => { const answer = await send(body); navigate('run/' + answer.job); };

function release(today, commands) {
  const { unreleased, git } = today;
  if (!unreleased.length) return card(text('Nothing waits for a release.'));
  const open = unreleased.filter((one) => !one.merged), releases = Boolean(commands.releases);
  const pushes = git.push && git.mode !== 'local';
  const after = releases ? ' A new version is then released' + (pushes ? ' and pushed to the remote.' : ' on this computer. Nothing is pushed.') : '';
  const listed = (tickets) => el('ul', null, tickets.map((one) => el('li', null, one.id + ' ' + one.title)));
  const merge = () => ask({
    title: releases ? 'Merge and release?' : 'Merge?', final: true, label: releases ? 'Merge and release' : 'Merge',
    note: el('div', { className: 'stack' }, text((git.mode === 'pr' ? 'Their pull requests are merged into ' : 'These are merged into ') + git.main + (git.mode === 'pr' ? ' on your Git host.' : pushes && !releases ? ' and pushed to the remote.' : '.') + after), mergeSteps(git) && text(mergeSteps(git)), listed(open)),
    submit: () => start({ action: 'merge', ids: open.map(({ id }) => id), release: releases }),
  });
  const only = () => ask({
    title: 'Release?', label: 'Release', note: el('div', { className: 'stack' }, text('Everything finished on ' + git.main + ' gets a new version.' + (pushes ? ' It is pushed to the remote.' : ' Nothing is pushed.')), listed(unreleased)),
    submit: () => start({ action: 'release' }),
  });
  return card(el('h3', null, count(unreleased.length, 'finished ticket') + (unreleased.length === 1 ? ' is' : ' are') + ' not released yet'),
    el('div', null, list(unreleased.map((one) => openRow(one.title, one.id + ', ' + (one.merged ? 'on ' + git.main : 'on its branch'), 'ticket/' + one.id)))),
    canAct() && bar(open.length ? button(releases ? 'Merge and release' : 'Merge', merge, { className: 'yes' }) : releases && button('Release', only, { className: 'primary' })),
    unreleased.filter((one) => /^https?:\/\//.test(one.link || '')).map((one) => bar(el('a', { href: one.link, target: '_blank', rel: 'noopener', className: 'button' }, 'Pull request of ' + one.id))));
}

function checks(commands) {
  const { gate = [], verify = [], afterRelease = [] } = commands;
  const row = (name, words, label, onclick) => el('div', { className: 'bar' }, el('span', { className: 'grow' }, el('strong', null, name), dim(words)), canAct() && button(label, onclick, { disabled: app.busy }));
  const one = () => ask({
    title: 'Run one check', label: 'Run it',
    fields: [{ key: 'kind', label: 'Check', options: verify }, { key: 'args', label: 'Extra words for the command', hint: 'Such as a file or a test name. May be empty.' }],
    submit: ({ kind, args }) => start({ action: 'verify', kind, args: args.split(/\s+/).filter(Boolean) }),
  });
  const rows = [
    gate.length > 0 && row('This project', gate.join(', ') + '.', 'Run the checks', job({ action: 'gate' })),
    afterRelease.length > 0 && row('What is on ' + app.today.git.main, 'Runs ' + afterRelease.join(', ') + '. A new failure becomes a ticket.', 'Test ' + app.today.git.main, job({ action: 'verify-main' })),
    verify.length > 0 && row('One check only', 'Pick ' + verify.join(', ') + '.', 'Choose', one),
  ].filter(Boolean);
  return rows.length ? list(rows) : dim('No checks are set. Add them under Settings.');
}

function sync({ remote }) {
  return card(text('Tickets changed on another computer show here once they are brought in from ' + remote + '. Nothing is pushed.'),
    canAct() && bar(button('Sync with ' + remote, job({ action: 'sync' }), { disabled: app.busy })));
}

function health() {
  const known = state(), { doctor } = known;
  const again = button(known.busy.doctor ? 'Checking' : 'Check again', () => { known.doctorAt = 0; fetchSlow('doctor', '/api/doctor'); redraw(); }, { disabled: Boolean(known.busy.doctor) });
  if (!doctor) return [dim(known.errors.doctor || 'Checking the setup.'), known.errors.doctor && bar(again)];
  const wrong = doctor.checks.filter((one) => one.state !== 'ok');
  return [
    known.note && el('div', { className: 'banner', role: 'status' }, known.note),
    wrong.map((one) => card(el('div', { className: 'bar' }, tag(one.state === 'fail' ? 'To fix' : 'Warning', one.state === 'fail' ? 'bad' : 'warn'), el('h3', null, one.name)), text(one.text), one.fix && dim('Fix: ' + one.fix))),
    el('details', { key: 'passed', className: 'card' }, el('summary', null, count(doctor.checks.length - wrong.length, 'check') + ' passed'), el('div', { className: 'stack' }, doctor.checks.filter((one) => one.state === 'ok').map((one) => checked(true, one.name)))),
    bar(again, canAct() && doctor.fixable && button('Repair', () => ask({
      title: 'Repair the setup?', label: 'Repair', note: 'Rewrites the ticket list, the ignore entries and the parts of the guides that factory keeps. Nothing is committed.',
      submit: async () => { const answer = await send({ action: 'doctor-fix' }); known.note = answer.message; known.doctorAt = 0; fetchSlow('doctor', '/api/doctor'); },
    }), { className: 'primary' })),
  ];
}

const WORDS = { ready: ['Ready', ''], filling: ['Filling up', 'warn'], 'nearly out': ['Nearly out', 'bad'], out: ['Out of usage', 'bad'], unknown: ['Usage not reported', ''], missing: ['Not installed', ''] };
function agents() {
  const known = state();
  if (!known.agents) return dim(known.errors.agents || 'Asking the agents how much they have left.');
  return card(known.agents.map((agent) => {
    const [words, tone] = WORDS[agent.state];
    const shared = agent.windows.filter(({ name }) => ['5h', 'weekly', 'limit'].includes(name));
    const most = shared.length ? Math.max(...shared.map(({ usedPercent }) => usedPercent)) : null;
    const resets = shared.filter(({ usedPercent, resetsAt }) => resetsAt && usedPercent === most)[0];
    return el('div', { className: 'stack' },
      el('div', { className: 'bar' }, el('strong', { className: 'grow' }, agent.name), el('span', { className: 'small ' + (tone || 'dim') }, words + (most === null ? '' : ', ' + Math.round(most) + '% used'))),
      most !== null && meter(Math.min(100, most), tone, agent.name + ' usage'),
      (resets || agent.from === 'run') && dim([resets && 'Resets at ' + clock(resets.resetsAt * 1000) + '.', agent.from === 'run' && 'Last known, ' + ago(agent.capturedAt) + ' ago.'].filter(Boolean).join(' ')));
  }));
}

function board(today, commands) {
  const { latest, state: updating, said } = today.update || {};
  return card(text(today.installed ? 'factory ' + today.installed + ' is installed. This board still runs ' + today.factory + '.' : 'This board runs factory ' + today.factory + '.' + (updating === 'installing' ? ' Installing ' + latest + '.' : latest ? ' The newest is ' + latest + '.' : '')),
    said && el('div', { className: 'stack' }, el('strong', null, 'Updating to ' + latest + ' did not work'), el('pre', { className: 'wrap' }, said)),
    canAct() && updating !== 'installing' && bar(latest && button(said ? 'Try again' : 'Update to ' + latest, askUpdate, { className: 'primary' }), button('Restart the board', askRestart, { className: today.installed ? 'primary' : '' }), today.update && !latest && button('Look for a newer factory', act({ action: 'update-look' })),
      commands.notifies && button('Send a test notice', act({ action: 'notify' }))));
}

export function render({ today, data }) {
  return [
    el('h1', null, 'Release and health'),
    el('div', { className: 'sides' },
      el('div', null, part('Ready to release', release(today, data)), part('Checks', checks(data)), data.remote && part('Sync', sync(data))),
      el('div', null, part('Setup', health()), part('Agents', agents()), part('This board', board(today, data)),
        part('Everything else', list([
          openRow('Cost', today.totals.cost ? today.totals.cost + ' so far' : 'What runs cost, and what to change', 'cost'),
          openRow('Settings', 'Agents, checks, releases, notices', 'settings'),
          openRow('All actions', 'Search for anything', 'actions'),
        ])))),
  ];
}
