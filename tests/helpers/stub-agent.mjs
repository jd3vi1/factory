/** Plays the next step the plan holds for the ticket named in the prompt, the way an agent would. */
/* global console, process, setTimeout */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const prompt = readFileSync(process.env.FACTORY_STUB_PROMPT, 'utf8');
// A review takes its steps from "<ticket>:review", a plan from "<ticket>:plan".
const [, verb, id] = /You are (still working on|working on|reviewing|planning) ticket ([A-Z]+-\d+)/.exec(prompt);
const ticket = verb === 'reviewing' ? `${id}:review` : verb === 'planning' ? `${id}:plan` : id;
const planFile = process.env.FACTORY_STUB_PLAN;
const steps = JSON.parse(readFileSync(planFile, 'utf8'))[ticket] ?? [];
const counter = `${planFile}.${ticket}`;
const at = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
writeFileSync(counter, String(at + 1));
const step = steps[at];
if (!step) {
  console.error(`stub: no step ${at + 1} for ${ticket}`);
  process.exit(3);
}

// A session that cannot be resumed: the CLI exits before doing anything, once.
if (process.env.FACTORY_STUB_RESUME && step.noResume) {
  const plan = JSON.parse(readFileSync(planFile, 'utf8'));
  plan[ticket][at] = { ...step, noResume: false };
  writeFileSync(planFile, JSON.stringify(plan));
  writeFileSync(counter, String(at));
  process.exit(1);
}

for (const [path, text] of Object.entries(step.write ?? {})) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
if (step.writeEnv) writeFileSync(step.writeEnv, process.env.FACTORY_RUN ?? '');
// The port variables the runner handed out, to a file.
if (step.writePorts) writeFileSync(step.writePorts, JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('FACTORY_PORT_')))));
if (step.sleep) await new Promise((resolve) => setTimeout(resolve, step.sleep));
// Works until a test makes this file, so the order of two runs does not hang on their speed.
for (const until = Date.now() + 90_000; step.waitFor && !existsSync(step.waitFor) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
for (const path of step.remove ?? []) rmSync(path, { force: true });
if (step.writePid) writeFileSync(step.writePid, String(process.pid));
if (step.usage) console.log(JSON.stringify({ type: 'usage', ...step.usage }));
if (step.limit) {
  console.log(JSON.stringify({ type: 'limit', ...step.limit }));
  process.exit(1);
}
if (step.hang) await new Promise((resolve) => setTimeout(resolve, 60_000));
if (step.exit !== undefined) process.exit(step.exit);

const status = step.status ?? (verb === 'reviewing' ? 'approve' : 'ready');
const building = verb !== 'reviewing' && verb !== 'planning';
if (building && status === 'ready' && !step.noTick) {
  const file = step.ticketFile ?? `docs/tickets/${id}-sample.json`;
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.criteria = data.criteria.map((c) => ({ ...c, checked: true }));
  // Asked for only when the project releases after the merge.
  if (prompt.includes('"logText"')) data.logText = { built: `the sample of ${ticket}.`, checked: 'the gate.' };
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}
if (building && existsSync('LOG.md') && status === 'ready') {
  writeFileSync('LOG.md', readFileSync('LOG.md', 'utf8').replace('- Built: TODO', '- Built: the sample.').replace('- Checked: TODO', '- Checked: the gate.'));
}
console.log(JSON.stringify({ status, handoff: step.handoff ?? `stub ${status}`, question: step.question }));
