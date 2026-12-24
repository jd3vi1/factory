/** What waits for a person, in the words of the simple view. It reads the board's data only, so it can be tested alone. */

/** Kinds a person can settle without knowing how the project is made. */
const KIND = { question: 'A question for you', answer: 'A question for you', plan: 'A plan to say yes to', approve: 'Ready to look at', draft: 'A plan to say yes to', answered: 'Ready to go on' };

/** One entry for each thing to settle, in the order to show them. */
export function asks({ questions = [], needs, drafts }) {
  const item = (kind, id, one) => ({ kind, id, label: KIND[kind], name: one.plain || one.title || id, one });
  return [
    ...questions.map((run) => item('question', run.ticket, run)),
    ...needs.flatMap((one) => {
      const kind = one.needs ? (one.needs.kind === 'answer' && one.planText ? 'plan' : one.needs.kind) : one.stopped.kind;
      return KIND[kind] ? [item(kind, one.id, one)] : [];
    }),
    // Anyone can have written an imported one, and an agent acts on it: that is for who looks after the board.
    ...drafts.filter((one) => !one.imported).map((one) => item('draft', one.id, one)),
  ];
}
/** What tells one request about a ticket from the next: it comes back when its run ends and asks again. */
export const markOf = ({ kind, one }) => JSON.stringify([kind, one.at, one.attempts, one.question?.id]);
/** Without what was settled a moment ago: the board may still list it until it has looked again. */
export const unsettled = (items, thanks) => (thanks ? items.filter((one) => one.id !== thanks.id || (one.kind !== 'answered' && markOf(one) !== thanks.mark)) : items);

/** What stands still for something technical: a merge, a stopped run, a usage limit, an imported ticket. */
export const technical = ({ needs, drafts, runs }) => needs.filter((one) => !KIND[one.needs ? one.needs.kind : one.stopped.kind]).length + drafts.filter((one) => one.imported).length + runs.filter((run) => run.state === 'dead' && !needs.some(({ id }) => id === run.ticket)).length;

const NUMBERS = ['Nothing needs', 'One thing needs', 'Two things need', 'Three things need', 'Four things need', 'Five things need'];
export const headline = (n) => (NUMBERS[n] || n + ' things need') + ' you';

/** What happens after a yes, which depends on what the project does with finished work. */
export const afterYes = ({ git }) => (git.mode === 'merge' ? 'It gets a last automatic check. If that goes well, it is put into the project by itself.' : 'It gets a last automatic check. After that, someone technical puts it into the project.');

/** Where a ticket stands, for the list of all work. `row` is a line of the ticket list. */
export function standing(row, names) {
  if (row.group === 'building') return 'Being made now';
  if (row.group === 'finished') return 'Finished';
  if (row.needs === 'merge') return 'Made. The last step is a technical one';
  if (row.group === 'needs') return KIND[row.needs === 'answer' && row.plan ? 'plan' : row.needs || row.stopped] || 'Stopped. Someone technical has to look';
  if (row.waitingOn.length) return 'Comes after: ' + row.waitingOn.map((id) => names.get(id) || id).join(', ');
  if (row.noDesign) return 'Has to be drawn first';
  return row.draft ? 'A plan to read' : 'Not started yet';
}

/** How much longer an update takes, from how long the last one took. Rounded up: it is a guess, and early is better than late. */
export function updateLeft({ startedAt, usualMs }, now = Date.now()) {
  if (!usualMs) return 'It can take a few minutes.';
  const left = usualMs - (now - Date.parse(startedAt));
  if (left <= 0) return 'It takes a little longer than last time.';
  return left < 50000 ? 'Less than a minute left.' : 'About ' + (left <= 60000 ? 'a minute' : Math.ceil(left / 60000) + ' minutes') + ' left.';
}

/** What the banner says about factory's own version, and which button goes with it. `first` is the version this page came with. */
export function updateNews(today, first, simple) {
  const { latest, state } = today.update || {}, say = (press, plain, detailed) => ({ press, words: simple ? plain : detailed });
  const left = state === 'installing' && today.update.startedAt ? updateLeft(today.update) : '';
  if (state === 'installing') return say(null, 'Factory is being updated. ' + left + ' This page comes back by itself.', 'Installing factory ' + latest + '. ' + left + ' The board restarts and this page loads again by itself.');
  if (today.installed) return say('restart', 'Factory ' + today.installed + ' is ready. It needs a restart, which takes a few seconds. ', 'factory ' + today.installed + ' is installed, but this board still runs ' + today.factory + '. ');
  if (first !== today.factory) return say('reload', 'Factory was updated to ' + today.factory + '. This page loads again once you have sent or cleared what you are writing. ', 'This board now runs factory ' + today.factory + '. The page loads again once what you are writing is sent or cleared. ');
  if (latest && state === 'failed') return say('failed', 'The update to Factory ' + latest + ' did not work. Everything still works as before. ', 'Updating to factory ' + latest + ' did not work. ');
  if (latest) return say('update', 'There is a newer Factory: ' + latest + '. ', 'factory ' + latest + ' is out. This board runs ' + today.factory + '. ');
  return { press: null, words: '' };
}
