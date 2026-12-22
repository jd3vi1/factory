/** Rewrite the parts the factory owns to this version's templates. Everything outside the markers stays. */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { findManaged, replaceManaged } from './managed.ts';
import { readSettings, type Settings } from './settings.ts';
import { readText } from './system.ts';
import { guideBlock, ticketsReadme } from './templates.ts';

export type UpgradeReport = { changed: string[]; skipped: string[]; warnings: string[] };

export type ManagedFile = {
  path: string;
  /** `current`, `stale`, `missing` (no file or no block) or `broken` (bad markers). */
  state: 'current' | 'stale' | 'missing' | 'broken';
  /** The rewritten file, when stale. */
  contents?: string;
  problem?: string;
};

/** How each file holding a managed block compares with this version's template. */
export function managedFiles(root: string, settings: Settings): ManagedFile[] {
  return [
    { path: settings.guide, body: guideBlock(settings) },
    { path: `${settings.tickets}/README.md`, body: findManaged(ticketsReadme(settings))!.body },
  ].map(({ path, body }): ManagedFile => {
    const text = readText(join(root, path));
    if (text === undefined) return { path, state: 'missing' };
    try {
      const block = findManaged(text);
      if (!block) return { path, state: 'missing' };
      const contents = replaceManaged(text, body);
      return contents === text ? { path, state: 'current' } : { path, state: 'stale', contents };
    } catch (error) {
      return { path, state: 'broken', problem: (error as Error).message };
    }
  });
}

export function upgrade(root: string, options: { dryRun?: boolean } = {}): UpgradeReport {
  const dir = resolve(root);
  const report: UpgradeReport = { changed: [], skipped: [], warnings: [] };
  for (const file of managedFiles(dir, readSettings(dir))) {
    if (file.state === 'stale') {
      if (!options.dryRun) writeFileSync(join(dir, file.path), file.contents!);
      report.changed.push(file.path);
    } else if (file.state === 'current') report.skipped.push(`${file.path}: up to date`);
    else if (file.state === 'broken') report.warnings.push(`${file.path}: ${file.problem}`);
    else report.warnings.push(`${file.path} has no factory block, so it was not changed. \`factory init\` adds one to the agent guide.`);
  }
  return report;
}
