/** A drafting agent: writes what FACTORY_STUB_DRAFT says and answers with its JSON, keeping the prompt. */
/* global console, process, setTimeout */
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const step = JSON.parse(readFileSync(process.env.FACTORY_STUB_DRAFT, 'utf8'));
writeFileSync(`${process.env.FACTORY_STUB_DRAFT}.prompt`, readFileSync(process.env.FACTORY_STUB_PROMPT, 'utf8'));
// What it sees of the person's uncommitted work.
if (step.see) writeFileSync(`${process.env.FACTORY_STUB_DRAFT}.seen`, step.see.map((path) => readFileSync(path, 'utf8')).join(''));
for (const [path, text] of Object.entries(step.write ?? {})) writeFileSync(path, text);
for (const path of step.remove ?? []) rmSync(path, { force: true });
// Someone else editing the real checkout meanwhile: absolute paths.
for (const [path, text] of Object.entries(step.meanwhile ?? {})) writeFileSync(path, text);
if (step.stage) execFileSync('git', ['add', '-A']);
if (step.hang) {
  writeFileSync(`${process.env.FACTORY_STUB_DRAFT}.cwd`, process.cwd());
  await new Promise((resolve) => setTimeout(resolve, 60_000));
}
if (step.exit !== undefined) process.exit(step.exit);
console.log(JSON.stringify(step.answer));
