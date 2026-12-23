import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Many tests start several processes, which crawl on a busy machine or a small CI runner.
    testTimeout: 60_000,
    env: {
      // Nearly every test starts the CLI: reuse its compiled modules between those processes.
      NODE_COMPILE_CACHE: join(tmpdir(), 'factory-test-compile-cache'),
      GIT_CONFIG_GLOBAL: join(import.meta.dirname, 'tests/helpers/gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
    },
  },
});
