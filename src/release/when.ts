import type { Config } from '../config/schema.ts';

/** False with `release.when: after-merge`: a run then bumps, logs and tags nothing. */
export const releasesInRun = (config: Config) => config.release.when === 'in-run';
