/**
 * Stands in for all three agent CLIs in the example board: `agent.mjs claude|codex|agy <the CLI's arguments>`. It
 * speaks each one's protocol and does scripted work, so every ticket there can run and nothing reaches a real agent.
 */
/* global console, process, setTimeout */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { MOCKUP_V2, STEPS } from './tickets.mjs';

const [, , cli, ...args] = process.argv;
const say = (event) => console.log(JSON.stringify(event));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const inHours = (hours) => Math.round(Date.now() / 1000 + hours * 3600);

if (args[0] === '--version') {
  console.log('0.0.0 (example)');
} else if (cli === 'claude' && args[1] === '/usage') {
  const reset = (hours) => {
    const at = new Date(inHours(hours) * 1000);
    const hour = at.getUTCHours();
    return `${at.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${at.getUTCDate()} at ${hour % 12 || 12}${hour < 12 ? 'am' : 'pm'} (UTC)`;
  };
  say({ type: 'result', result: `Current session: 34% used · resets ${reset(3)}\nCurrent week (all models): 21% used · resets ${reset(80)}\nCurrent week (Opus only): 48% used · resets ${reset(80)}` });
} else if (cli === 'codex' && args[0] === 'app-server') {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id } = JSON.parse(line);
    // Nearly out, so that the board warns and a run is held back.
    const window = (usedPercent, minutes, hours) => ({ usedPercent, windowDurationMins: minutes, resetsAt: inHours(hours) });
    if (id === 1) say({ id, result: {} });
    if (id === 2) say({ id, result: { rateLimits: { limitId: 'codex', primary: window(97, 300, 2), secondary: window(64, 10080, 60) } } });
  }
} else if (cli === 'agy' && args[0] === 'usage') {
  process.exitCode = 1; // The board falls back on the last run's reading.
} else {
  await work(cli === 'claude' ? args[args.indexOf('-p') + 1] : cli === 'agy' ? args[args.indexOf('--print') + 1] : args.at(-1));
}

function write(path, text) {
  mkdirSync(path.split('/').slice(0, -1).join('/') || '.', { recursive: true });
  writeFileSync(path, text);
}

/** A drafting run asks for a ticket in words, and writes nothing. */
async function draft(prompt) {
  const asked = (/^(?:The request|The change asked for): (.+)$/m.exec(prompt)?.[1] ?? 'A new page').trim();
  if (cli === 'claude') say({ type: 'assistant', message: { content: [{ type: 'text', text: 'I read the project, then write the ticket.' }] } });
  await wait(4000);
  finish({
    title: asked.slice(0, 80), type: 'feature', priority: 'P2', epic: 'Checkout', what: `Asked for: ${asked}`,
    criteria: ['It works as asked', 'A test covers it'], startHere: ['src/price.js'], verify: ['node --test test'], dependsOn: [],
    recommended: { agent: 'claude', model: 'sonnet', effort: 'medium', why: 'A clear, small change.' },
    ...prompt.includes('plain says') && { plain: { title: asked.slice(0, 80), about: 'It works the way you asked for.' } },
  });
}

/** A design ticket: two screens and a note, and nothing outside its folder. */
function drawDesign(prompt, ticket, read, file) {
  const colour = prompt.includes('asked for these changes') ? '#25506b' : '#7a3b1d';
  const screen = (title, lines) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 560" width="320" height="560" font-family="sans-serif"><rect width="320" height="560" fill="#fffaf3"/><rect width="320" height="72" fill="${colour}"/><text x="20" y="45" font-size="22" fill="#fff">${title}</text>${lines.map((line, at) => `<rect x="20" y="${100 + at * 76}" width="280" height="60" rx="8" fill="#fff" stroke="${colour}"/><text x="36" y="${136 + at * 76}" font-size="16" fill="#222">${line}</text>`).join('')}</svg>\n`;
  write(`${ticket.design}Choose.svg`, screen('Gift wrapping', ['No wrapping', 'Plain paper, 3.00', 'Add a card']));
  write(`${ticket.design}Overview.svg`, screen('Your order', ['Two mugs, 18.00', 'Gift wrapping, 3.00', 'Total, 21.00']));
  write(`${ticket.design}README.md`, '# Gift wrapping\n\nChoose.svg is the choice, Overview.svg the order with it. To decide: is the card free?\n');
  const now = read();
  now.criteria = now.criteria.map((c) => (/owner.*approv/i.test(c.text) ? c : { ...c, checked: true }));
  if (prompt.includes('"logText"')) now.logText = { built: `${ticket.title}.`, checked: 'The design check.' };
  writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
  finish({ status: 'blocked', handoff: 'Two screens to look at. Start with Choose.svg.', question: '' });
}

async function work(prompt) {
  if (prompt.startsWith('You are writing one ticket')) return draft(prompt);
  // A resumed session is told only the ticket's number and what failed.
  const file = /Ticket file: (\S+\.json)/.exec(prompt)?.[1] ?? `docs/tickets/${readdirSync('docs/tickets').find((name) => name.startsWith(`${/ticket (\S+),/.exec(prompt)[1]}-`))}`;
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const ticket = read();
  const step = STEPS[ticket.id] ?? {};
  if (cli === 'claude') say({ type: 'system', subtype: 'init', session_id: `example-${ticket.id}`, claude_code_version: '0.0.0' });
  // What a real session reports: what it reads, says, changes and runs.
  const name = ticket.id.toLowerCase().replace(/\W/g, '');
  const acts = [
    [{ type: 'tool_use', name: 'Bash', input: { command: 'cat package.json; grep -rn "export const" src' } }, { type: 'tool_use', name: 'Read', input: { file_path: `${process.cwd()}/${file}` } }],
    [{ type: 'text', text: `The ticket is clear. I start with ${ticket.criteria[0]?.text.toLowerCase() ?? 'the page'}.` }, { type: 'tool_use', name: 'Write', input: { file_path: `${process.cwd()}/src/${name}.js` } }],
    [{ type: 'tool_use', id: 'tests', name: 'Bash', input: { command: 'node --test test 2>&1 | tail -20' } }],
  ];
  for (let left = step.seconds ?? 8, turn = 0; left > 0; left -= 2, turn++) {
    if (cli === 'claude') {
      if (turn % 4 === 3) say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tests', content: '4 tests passed' }] } });
      else say({ type: 'assistant', message: { content: acts[turn % 4] } });
    }
    await wait(2000);
  }

  if (step.asks && !ticket.answer) return finish({ status: 'blocked', handoff: 'Waiting for a decision.', question: step.asks });

  if (ticket.design) return drawDesign(prompt, ticket, read, file);

  const source = `src/${name}.js`;
  // Wrong the first time, so the gate catches it and the retry puts it right.
  const wrong = step.wrongFirst && !existsSync(source);
  write(source, `/** ${ticket.title.replaceAll('*/', '')} */\nexport const ${name} = () => ${wrong ? "'not yet'" : "'done'"};\n`);
  write(`test/${name}.test.js`, `import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { ${name} } from '../src/${name}.js';\n\ntest('${ticket.id}', () => assert.equal(${name}(), 'done'));\n`);
  if (prompt.includes('asked for these changes') && ticket.review) write('review/basket.html', MOCKUP_V2);

  const now = read();
  const owner = (text) => /owner.*approv/i.test(text);
  // Naming one of the options was the approval, so it is recorded.
  const chosen = (text) => ticket.answer && /one of/i.test(text);
  now.criteria = now.criteria.map((c) => (owner(c.text) && !chosen(c.text) ? c : { ...c, checked: true }));
  if (prompt.includes('"logText"')) now.logText = { built: `${ticket.title}.`, checked: 'The example gate.' };
  writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
  if (now.criteria.some((c) => !c.checked)) return finish({ status: 'blocked', handoff: 'The basket page is ready to look at.', question: '' });
  finish({ status: 'ready', handoff: 'Built and tested.', question: '' });
}

function finish(result) {
  if (cli === 'claude') {
    say({ type: 'result', subtype: 'success', is_error: false, structured_output: result, total_cost_usd: 0.12, usage: { input_tokens: 4000, cache_read_input_tokens: 52000, cache_creation_input_tokens: 9000, output_tokens: 2100 } });
  } else if (cli === 'agy') {
    say({ event: 'result', result: { status: 'SUCCESS', structured_output: result, usage: { input_tokens: 61000, output_tokens: 1900, cache_read_tokens: 48000 } } });
  } else {
    say({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) } });
    say({ type: 'turn.completed', usage: { input_tokens: 61000, cached_input_tokens: 48000, output_tokens: 1900, reasoning_output_tokens: 300 } });
  }
}
