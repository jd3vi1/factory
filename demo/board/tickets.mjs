/** An invented shop whose tickets stand in every state the board can show, and what the scripted agent does with them. */

const DAY = 86_400_000;
const day = (ago) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);

const page = (title, body, extra = '') => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${title}</title>
<link rel="stylesheet" href="shop.css">
<style>body { font: 16px/1.5 system-ui, sans-serif; margin: 0; padding: 32px; color: #1c2430; background: #faf7f2; } main { max-width: 560px; margin: auto; } .line { display: flex; justify-content: space-between; padding: 12px 0; border-bottom: 1px solid #ddd3c4; } button { font: inherit; padding: 10px 18px; border: 0; border-radius: 6px; background: #7a3b1d; color: #fff; }</style>
<main><h1>${title}</h1>${body}</main>
${extra}
</html>
`;
const basket = (note) => page('Your basket', `
<div class="line"><span>Blue mug</span><span>12.00</span></div>
<div class="line"><span>Tea towel, two</span><span>9.50</span></div>
<div class="line"><strong>Total</strong><strong id="total">21.50</strong></div>
<p>${note}</p>
<button id="add">Add another mug</button>`, `<script>
let total = 21.5;
document.getElementById('add').onclick = () => { total += 12; document.getElementById('total').textContent = total.toFixed(2); };
</script>`);
const MOCKUP = basket('Delivery is worked out at the next step.');
/** After changes are asked for. */
export const MOCKUP_V2 = basket('Free delivery from 30.00. <em>Changed after your review.</em>');

const phone = (title, colour, rows) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 560" font-family="system-ui, sans-serif">
<rect width="320" height="560" rx="28" fill="${colour}"/><rect x="12" y="12" width="296" height="536" rx="20" fill="#fffdf9"/>
<text x="32" y="64" font-size="24" font-weight="700" fill="#1c2430">${title}</text>
${rows.map((row, i) => `<rect x="32" y="${92 + i * 72}" width="256" height="56" rx="8" fill="#efe6d8"/><text x="48" y="${126 + i * 72}" font-size="16" fill="#1c2430">${row}</text>`).join('\n')}
<rect x="32" y="476" width="256" height="48" rx="8" fill="${colour}"/><text x="160" y="506" font-size="16" text-anchor="middle" fill="#fff">Continue</text>
</svg>
`;

/** Files on main besides the tickets. */
export const FILES = {
  'README.md': '# Corner shop\n\nAn invented project for trying out the board. Nothing here is real.\n',
  'src/price.js': "export const price = (cents) => (cents / 100).toFixed(2);\n",
  'test/price.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { price } from '../src/price.js';\n\ntest('price', () => assert.equal(price(1250), '12.50'));\n",
  'designs/checkout/address.svg': phone('Address', '#7a3b1d', ['Name', 'Street', 'Town']),
  'designs/checkout/payment.svg': phone('Payment', '#25506b', ['Card', 'Voucher', 'Pay in the shop']),
  'designs/checkout/prototype.html': page('Checkout prototype', '<p>This mock-up runs its own script, in a sandbox.</p><p>Step <strong id="step">1</strong> of 3</p><button id="next">Next step</button>',
    '<script src="steps.js"></script>'),
  'designs/checkout/steps.js': "const step = document.getElementById('step');\ndocument.getElementById('next').onclick = () => { step.textContent = String(Number(step.textContent) % 3 + 1); };\n",
  'designs/checkout/shop.css': 'h1 { color: #7a3b1d; }\n',
  'designs/sign-in.svg': phone('Sign in', '#2f5d3a', ['Email', 'Password']),
};

/** What T-003's run left on its branch for the owner to look at. */
const REVIEW_FILES = {
  'review/basket.html': MOCKUP,
  'review/basket-phone.svg': phone('Basket', '#7a3b1d', ['Blue mug 12.00', 'Tea towel 9.50', 'Total 21.50']),
  'review/wording.txt': 'Button: Add another mug\nEmpty basket: Your basket is empty. Shall we look at mugs?\nToo many: We only have 6 of these.\n',
  'src/basket.js': "export const total = (lines) => lines.reduce((sum, { cents, count }) => sum + cents * count, 0);\n",
};

const MODELS = { claude: { sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6' }, codex: { sol: 'gpt-5.6-sol' }, agy: { helium: 'gemini-helium' } };
const NAMES = { claude: 'Claude Code', codex: 'Codex CLI', agy: 'Antigravity CLI' };
const attempt = (ago, outcome, stopReason, { provider = 'claude', model = 'sonnet', seconds = 240, ...rest } = {}) => ({
  startedAt: new Date(Date.now() - ago * DAY).toISOString(), provider, agent: NAMES[provider], model: MODELS[provider][model], effort: 'medium', outcome, stopReason, seconds, gateSeconds: 9, promptBytes: 5200,
  tokens: { input: 410_000, cachedInput: 360_000, output: 9_000 },
  cost: provider === 'claude' ? { amount: 0.41, unit: 'usd', source: 'reported', basis: 'Example' } : null, ...rest,
});
const by = (agent, model, why) => ({ agent, model, effort: 'medium', why });
const open = (...texts) => texts.map((text) => ({ checked: false, text }));
const ticked = (...texts) => texts.map((text) => ({ checked: true, text }));
const OWNER = 'The owner approved the basket page';

const LOOK = `The basket, the checkout and the sign-in page were made one after another, and each has its own buttons, lines and spacing.

Write down one look for all of them in review/look/. **Try it:** answer "Looks good" or press Approve, then build the ticket: it is released without another agent run.

Cover these:
1. \`Buttons\`: one main action a page, the others quiet.
2. \`Lists\`: name on the left, amount on the right, a line between them.
3. \`Messages\`: what happened, then what to do next.

Rules to keep:
- Text is at least 16 px, on a phone too.
- Nothing moves for longer than a fifth of a second.
- Every colour keeps a contrast of 4.5 to 1 on its background.

Out of scope: the logo, photographs of products, and mails.`;
const LOOK_DONE = ['Buttons, lists and messages each have a rule and a drawing', 'Every colour in use is named once, with where it may stand', 'The README ends with the decisions left for the owner'];
const LOOK_FILES = {
  'review/look/README.md': '# How the shop looks\n\nOne page of pieces, `pieces.svg`, and the rules for them.\n\n| Piece | Rule |\n|---|---|\n| Button | One main action a page |\n| List | Name left, amount right |\n| Message | What happened, then what to do |\n\n## Decisions for the owner\n\n1. **Brown stays the main colour.** Blue is kept for links.\n2. Prices have two decimals everywhere, also when they are round.\n',
  'review/look/pieces.svg': phone('Pieces', '#7a3b1d', ['A button', 'A list', 'A message']),
  ...Object.fromEntries(['button', 'list', 'message', 'price', 'field', 'link', 'page', 'colour'].map((name) => [`src/look/${name}.css`, `.${name} { font: inherit; }\n`])),
};

const TICKETS = [
  { slug: 'refund-rounding', title: 'Choose how refunds are rounded', epic: 'Checkout', status: 'needs-human', priority: 'P1', type: 'feature',
    what: 'Refund part of an order. **Try it:** answer the question on the board, then run the ticket.',
    criteria: open('A partial refund adds up to the amount paid', 'Refunding twice never exceeds the order total'),
    question: 'A refund of one item out of three does not divide evenly. Round each line, or only the total?',
    plain: { title: 'Rounding refunds', about: 'Say a customer paid 10.00 for three mugs and sends one back. A third of 10.00 is 3.333, so someone has to decide who gets the last cent.', choices: [
      { label: 'Round each mug', about: 'Every returned mug gives back 3.33. After all three, the shop keeps one cent.' },
      { label: 'Make the total come out right', about: 'The last mug gives back 3.34, so the customer gets exactly 10.00.' }] }, agentUsage: [attempt(0.2, 'Blocked', 'needs-human')] },
  { slug: 'voucher-codes', title: 'Accept voucher codes', epic: 'Checkout', status: 'needs-human', priority: 'P2', type: 'feature',
    what: 'Take one voucher code per order. Try it: read the plan and approve it, or answer with what to do instead.',
    criteria: open('A valid code lowers the total', 'An expired code says when it expired'),
    plain: { title: 'Voucher codes', about: 'A customer can type one voucher code for each order, and the total goes down straight away. If a code is wrong, too old or already used, the shop says which.' },
    question: 'Is this plan right?', plan: { approved: false, text: '1. Keep codes in src/vouchers.js with an end date.\n2. Check the code when the basket total is worked out.\n3. Show one message each for unknown, expired and used codes.\n\nNot included: more than one code per order.' } },
  { slug: 'basket-page', title: 'Show a basket with a running total', epic: 'Checkout', status: 'in-progress', priority: 'P1', type: 'feature',
    what: 'A basket page with a total that follows every change. Try it: press "See the files", step through them with the arrow keys, then approve or ask for changes and run it again.',
    criteria: open('The total changes with every line', 'Removing the last line shows the empty basket', OWNER),
    branch: { files: REVIEW_FILES, record: {
      criteria: [...ticked('The total changes with every line', 'Removing the last line shows the empty basket'), ...open(OWNER)],
      plain: { title: 'The new basket page', about: 'It shows what is in the basket, with a total that changes as things are added.', check: ['Press the button. Does the total follow?', 'Is it easy to read on a phone?', 'Is this how we talk to customers?'] },
      review: [
        { path: 'review/basket.html', what: 'Press the button: the total should follow.' },
        { path: 'review/basket-phone.svg', what: 'The same page on a phone.' },
        { path: 'review/wording.txt', what: 'Is this how we talk to customers?' },
        { path: 'review/empty-basket.png', what: 'Missing on purpose: this is how a lost file looks.' },
      ],
      agentUsage: [attempt(0.1, 'Blocked', 'needs-human', { model: 'opus', seconds: 610 })] } } },
  { slug: 'checkout-steps', title: 'Checkout in three steps', epic: 'Checkout', status: 'ready', priority: 'P1', type: 'feature',
    what: 'Build the steps as drawn in designs/checkout/. Try it: open the designs in this ticket, then run it.',
    criteria: open('Address, payment and overview each have a page', 'Going back keeps what was typed'), recommended: by('claude', 'opus', 'Several pages that share state.') },
  { slug: 'order-mail', title: 'Send a confirmation after an order', epic: 'Checkout', status: 'ready', priority: 'P2', type: 'feature', dependsOn: ['T-004'],
    what: 'Send one mail for each order. It waits until T-004 is closed.', criteria: open('One order sends exactly one mail') },
  { slug: 'gift-wrap', title: 'Offer gift wrapping', epic: 'Checkout', status: 'ready', priority: 'P3', type: 'feature',
    what: 'Its design is not made yet, so it cannot be run. Try it: press Make its design, build the ticket that makes, then approve the drawing.', criteria: open('Make the canvas with /design and export it to designs/gift-wrap/', 'Wrapping adds 3.00 to the total') },
  { slug: 'sign-in', title: 'Sign in with email and password', epic: 'Accounts', status: 'ready', priority: 'P1', type: 'feature',
    what: 'Build it as in designs/sign-in.svg. Try it: this run asks a question of its own.', criteria: open('A wrong password says so without saying which part was wrong', 'Five wrong tries lock the account for ten minutes') },
  { slug: 'password-reset', title: 'Reset a forgotten password', epic: 'Accounts', status: 'ready', priority: 'P2', type: 'feature',
    what: 'Try it: the first attempt fails the checks, and the retry puts it right. Watch it under Runs.', criteria: open('A reset link works once', 'A link older than an hour is refused') },
  { slug: 'delete-account', title: 'Delete an account and its data', epic: 'Accounts', status: 'ready', priority: 'P2', type: 'feature',
    what: 'Try it: this run takes two minutes, long enough to press Stop. Its work is kept, and Go on picks it up.', criteria: open('Orders stay, without a name', 'The person gets a last mail') },
  { slug: 'session-length', title: 'Stay signed in for thirty days', epic: 'Accounts', status: 'in-progress', priority: 'P3', type: 'feature',
    what: 'Its run died when the computer restarted. Try it: Go on.', criteria: [...ticked('A session lasts thirty days'), ...open('Changing the password ends every session')],
    branch: { files: { 'src/session.js': 'export const DAYS = 30;\n' }, record: { agentUsage: [attempt(0.05, 'Interrupted', 'interrupted', { seconds: 95 })] } }, died: true },
  { slug: 'sales-export', title: 'Export the month as CSV', epic: 'Reports', status: 'in-progress', priority: 'P2', type: 'feature',
    what: 'Finished on its branch. Try it: see the changed files, then press Merge.',
    criteria: open('One row per order', 'Text with a comma is quoted'),
    branch: { files: { 'src/export.js': "const quote = (text) => (/[\",]/.test(text) ? `\"${text.replaceAll('\"', '\"\"')}\"` : text);\nexport const row = (order) => [order.id, order.name, order.total].map(String).map(quote).join(',');\n",
      'test/export.test.js': "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { row } from '../src/export.js';\n\ntest('quotes a comma', () => assert.equal(row({ id: 1, name: 'Mug, blue', total: 12 }), '1,\"Mug, blue\",12'));\n" },
    record: { status: 'done', unreleased: true, criteria: ticked('One row per order', 'Text with a comma is quoted'), logText: { built: 'A CSV export of the month.', checked: 'The example gate.' }, agentUsage: [attempt(0.3, 'Check passed', 'passed', { seconds: 380 })] } } },
  { slug: 'stock-report', title: 'List what is nearly sold out', epic: 'Reports', status: 'ready', priority: 'P2', type: 'feature', recommended: by('codex', 'sol', 'A small query and a table.'),
    what: 'Its agent is nearly out of usage. Try it: the run dialog warns, and the run stops with the reset time. Then choose another agent under Agent.', criteria: open('Items under five are listed, fewest first') },
  { slug: 'slow-report', title: 'Make the yearly report faster', epic: 'Reports', status: 'ready', priority: 'P3', type: 'chore', recommended: by('agy', 'helium', 'One slow loop to replace.'),
    what: 'Try it: edit this ticket, move it, or drag its card to another column.', criteria: open('Ten thousand orders take under a second'), notes: [{ date: day(2), text: 'Measured 14 seconds with last year\'s orders.' }],
    agentUsage: [attempt(2, 'Check failed', 'gate', { provider: 'agy', model: 'helium', gateFailure: 'test' })] },
  { slug: 'time-zones', title: 'Orders near midnight show the wrong day', epic: 'Reports', status: 'backlog', priority: 'P1', type: 'bug', draft: true, source: { kind: 'github', url: 'https://github.com/example/corner-shop/issues/12' },
    what: 'Imported from an issue, so anyone may have written this. Try it: read it, then accept or edit it.\n\n<b>This tag stays text.</b>', criteria: open('An order at 23:59 is listed on its own day') },
  { slug: 'dark-mode', title: 'A dark theme', epic: 'Look and feel', status: 'backlog', priority: 'P3', type: 'feature', draft: true,
    plain: { title: 'Dark colours at night', about: 'The shop turns dark for people whose phone or computer is set to dark.' },
    what: 'Follow the setting of the device.', criteria: open('Every text keeps a contrast of 4.5 to 1') },
  { slug: 'nicer-buttons', title: 'Nicer buttons', epic: 'Look and feel', status: 'backlog', priority: 'P3', type: 'chore',
    what: 'Its criterion is too vague, and the ticket says so. Try it: edit it into something that can be checked.', criteria: open('It works.') },
  { slug: 'prices', title: 'Show prices with two decimals', epic: 'Checkout', status: 'done', priority: 'P1', type: 'feature', version: '0.1.1',
    what: 'Finished and released.', criteria: ticked('1250 cents shows as 12.50'), agentUsage: [attempt(6, 'Check passed', 'passed')] },
  { slug: 'shop-name', title: 'Put the shop name in the header', epic: 'Look and feel', status: 'done', priority: 'P2', type: 'feature', version: '0.1.0',
    what: 'Finished on the second attempt.', criteria: ticked('The name links to the first page'), agentUsage: [attempt(8, 'Check failed', 'gate', { gateFailure: 'test' }), attempt(7.9, 'Check passed', 'passed')] },
  { slug: 'fax-orders', title: 'Take orders by fax', epic: 'Reports', status: 'wontfix', priority: 'P3', type: 'feature', what: 'Decided against.', criteria: open('A fax becomes an order') },
  { slug: 'back-in-stock', title: 'Tell people when an item is back', epic: 'Reports', status: 'in-progress', priority: 'P1', type: 'feature', recommended: by('codex', 'sol', 'A small job on a timer.'),
    what: 'Its agent ran out of usage half way. Try it: hand it over to another agent, which goes on with the work on the branch.', criteria: [...ticked('A person can ask to be told'), ...open('One mail goes out when the item is back')],
    branch: { files: { 'src/waiting.js': 'export const waiting = new Map();\n' }, record: {
      notes: [{ date: day(0), text: 'The run stopped on a codex usage limit; the work so far is kept on codex/T-020.' }, { date: day(0), text: 'Usage limit reached, so I stopped early. The list of waiting people is in src/waiting.js. Next: send the mail when stock goes above zero.' }],
      agentUsage: [attempt(0.03, 'Usage limit', 'usage-limit', { provider: 'codex', model: 'sol', seconds: 310, limits: { after: { capturedAt: new Date().toISOString(), windows: [{ name: '5h', minutes: 300, usedPercent: 100, resetsAt: Math.round(Date.now() / 1000) + 7200 }] } } })] } } },
  { slug: 'shop-look', title: 'Write down how the shop looks', epic: 'Look and feel', status: 'ready', priority: 'P2', type: 'feature',
    what: LOOK, criteria: open(...LOOK_DONE, 'The owner approves the look.'),
    branch: { files: LOOK_FILES, record: { status: 'needs-human', criteria: [...ticked(...LOOK_DONE), ...open('The owner approves the look.')],
      question: 'Do you approve the look in `review/look/` as drawn, with its two decisions at the end of the README?',
      review: [{ path: 'review/look/README.md', what: 'The rules, and the two decisions at the end' }, { path: 'review/look/pieces.svg', what: 'Every piece on one page' }],
      notes: [{ date: day(0), text: 'The look is drawn and waits only for the owner. **What was made:** one page of pieces and a README with the rules. The colours are the ones the shop has today.' }],
      agentUsage: [attempt(0.02, 'Blocked', 'needs-human', { model: 'opus', seconds: 940 })] } } },
  { slug: 'plan-loyalty', title: 'Plan: a card for regular customers', epic: 'Loyalty', status: 'ready', priority: 'P1', type: 'feature',
    what: 'Work out how regular customers collect stamps. Try it: leave out a ticket that another one needs, put it back, then approve. The tickets are made and linked.',
    criteria: open('The build tickets are proposed, each with what it waits for', 'The owner approves the plan.'),
    branch: { files: { 'plans/loyalty.md': '# A card for regular customers\n\nOne stamp for each order. Ten stamps are a free mug.\n' }, record: { status: 'needs-human',
      criteria: [...ticked('The build tickets are proposed, each with what it waits for'), ...open('The owner approves the plan.')], question: 'Do you approve this plan?',
      review: [{ path: 'plans/loyalty.md', what: 'The whole plan, on one page' }],
      proposes: [
        { key: 'A', title: 'Count stamps for each customer', what: 'One stamp for each paid order, kept with the account.', criteria: ['A paid order adds one stamp', 'A refund takes it back'], startHere: ['plans/loyalty.md'] },
        { key: 'B', title: 'Show the stamps on the account page', criteria: ['Ten places, filled as stamps come in'], dependsOn: ['A'] },
        { key: 'C', title: 'Give a free mug for ten stamps', criteria: ['The mug costs nothing in the basket', 'The card starts over'], dependsOn: ['A'] },
        { key: 'D', title: 'Tell customers when the card is full', criteria: ['One mail for each full card'], dependsOn: ['C'], priority: 'P3' },
      ], agentUsage: [attempt(0.04, 'Blocked', 'needs-human', { model: 'opus', seconds: 520 })] } } },
  { slug: 'plan-gift-cards', title: 'Plan: gift cards', epic: 'Loyalty', status: 'done', priority: 'P2', type: 'feature', version: '0.1.1',
    what: 'Approved before its tickets were made. Try it: create them, or say that none are needed.', criteria: ticked('The build tickets are proposed', 'The owner approved the plan'),
    proposes: [{ key: 'A', title: 'Sell a gift card', criteria: ['It has a code of its own'] }, { key: 'B', title: 'Pay with a gift card', criteria: ['What is left stays on it'], dependsOn: ['A'] }], agentUsage: [attempt(3, 'Check passed', 'passed')] },
  { slug: 'design-account', title: 'Design: One page for the account', epic: 'Loyalty', status: 'ready', priority: 'P1', type: 'feature', design: 'designs/account/',
    what: 'Draw the account page. Try it: choose between the pictures, then approve the drawing. The ticket that builds it can start.', criteria: open('Every state is drawn', 'The owner approves the design.'),
    branch: { files: { 'designs/account/README.md': '# The account page\n', 'designs/account/full.svg': phone('Account', '#25506b', ['Orders', 'Address', 'Stamps: 4 of 10']), 'designs/account/empty.svg': phone('Account', '#25506b', ['No orders yet', 'Address', 'Stamps: none yet']) }, record: { status: 'needs-human',
      criteria: [{ checked: true, text: 'Every state is drawn', proof: 'full.svg and empty.svg, looked at side by side' }, ...open('The owner approves the design.')], question: 'Do you approve the design?',
      review: [{ path: 'designs/account/full.svg', what: 'With orders and four stamps' }, { path: 'designs/account/empty.svg', what: 'A new customer' }], agentUsage: [attempt(0.03, 'Blocked', 'needs-human', { seconds: 300 })] } } },
  { slug: 'account-page', title: 'One page for the account', epic: 'Loyalty', status: 'ready', priority: 'P1', type: 'feature', dependsOn: ['T-024'], startHere: ['designs/account/'],
    what: 'Build the page as drawn in designs/account/. It waits until the drawing is approved and released.', criteria: open('It matches designs/account/') },
  { slug: 'sale-banner', title: 'Three banners for the summer sale', epic: 'Look and feel', status: 'ready', priority: 'P1', type: 'feature',
    what: 'Draw three banners to choose from. Try it: press one, and add what should change. A yes alone is not taken here.', criteria: open('Three banners are drawn', 'The owner approves one of the options.'),
    branch: { files: { 'review/banners/a.svg': phone('Summer sale', '#8a3b12', ['Sun and sea', 'Mugs 20% off']), 'review/banners/b.svg': phone('Summer sale', '#25506b', ['A quiet beach', 'Mugs 20% off']), 'review/banners/c.svg': phone('Summer sale', '#2f6b3a', ['A garden party', 'Mugs 20% off']) }, record: { status: 'needs-human',
      criteria: [...ticked('Three banners are drawn'), ...open('The owner approves one of the options.')], question: 'Which banner do you approve: A (sun and sea), B (quiet beach, our recommendation) or C (garden party)?',
      plain: { title: 'Three banners for the summer sale', choices: [{ label: 'A: Sun and sea', about: 'Bright and loud.' }, { label: 'B: Quiet beach', about: 'Calm. We recommend it.' }, { label: 'C: Garden party', about: 'Friendly, with many small things.' }] },
      review: ['a', 'b', 'c'].map((name) => ({ path: `review/banners/${name}.svg`, what: `Banner ${name.toUpperCase()}` })), agentUsage: [attempt(0.02, 'Blocked', 'needs-human', { seconds: 420 })] } } },
];

/** What the scripted agent does differently for a ticket. Any other, also one made on the board, is simply built. */
export const STEPS = {
  'T-007': { asks: 'Should someone who signs in on a new device get a mail about it?' },
  'T-008': { wrongFirst: true },
  'T-009': { seconds: 120 },
};

export const tickets = TICKETS.map(({ slug, branch, died, ...data }, index) => {
  const id = `T-${String(index + 1).padStart(3, '0')}`;
  const ticket = { id, created: day(10), recommended: by('claude', 'sonnet', 'Clear and small.'), ...data };
  return { id, died, file: `docs/tickets/${id}-${slug}.json`, ticket, branch: branch && { files: branch.files, ticket: { ...ticket, ...branch.record } } };
});

/** The heading left by the last unattended run. */
export const SUMMARY = {
  startedAt: new Date(Date.now() - DAY).toISOString(), finishedAt: new Date(Date.now() - DAY + 3_600_000).toISOString(), exitCode: 2,
  tickets: [['T-017', 'released'], ['T-011', 'waiting-merge'], ['T-001', 'needs-person'], ['T-003', 'needs-person'], ['T-013', 'failed']]
    .map(([id, outcome]) => ({ id, title: tickets.find((t) => t.id === id).ticket.title, outcome, costs: { usd: { amount: 0.41, estimated: false } }, seconds: 240, attempts: 1 })),
  checks: [], firstPassRate: 0.5, untouchedRate: 1, medianReleaseSeconds: 600,
};
