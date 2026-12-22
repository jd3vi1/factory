/** A drafting agent: writes what FACTORY_STUB_DRAFT says and answers with its JSON, keeping the prompt. */
/* global console, process */
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const step = JSON.parse(readFileSync(process.env.FACTORY_STUB_DRAFT, 'utf8'));
writeFileSync(`${process.env.FACTORY_STUB_DRAFT}.prompt`, readFileSync(process.env.FACTORY_STUB_PROMPT, 'utf8'));
for (const [path, text] of Object.entries(step.write ?? {})) writeFileSync(path, text);
for (const path of step.remove ?? []) rmSync(path, { force: true });
if (step.stage) execFileSync('git', ['add', '-A']);
if (step.exit !== undefined) process.exit(step.exit);
console.log(JSON.stringify(step.answer));
