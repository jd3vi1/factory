/** Values a config may leave out. */
export const CONFIG_FILE = 'factory.config.json';

export const DEFAULT_COMMANDS = { tickets: 'factory', run: 'factory run', verify: 'factory verify' };

export const DEFAULT_STATUSES = {
  needsHuman: { id: 'needs-human', label: 'Needs you' },
  inProgress: { id: 'in-progress', label: 'In progress' },
  ready: { id: 'ready', label: 'Ready' },
  backlog: { id: 'backlog', label: 'Backlog' },
  done: { id: 'done', label: 'Done' },
  wontfix: { id: 'wontfix', label: "Won't fix" },
};

export const DEFAULT_TYPES = ['feature', 'bug', 'chore'];
export const DEFAULT_PRIORITIES = ['P1', 'P2', 'P3'];
/**
 * What a run may not change and release by itself. Of package.json, which mixes settings with dependencies, only
 * the keys that decide what the gate runs: `<glob>#<key-glob>`.
 */
export const DEFAULT_PROTECTED = [
  CONFIG_FILE,
  '.github/workflows/**',
  '**/{vitest,jest,playwright}.config.*',
  '**/vitest.workspace.*',
  '**/pytest.ini',
  '**/{eslint.config.*,.eslintrc*}',
  '**/{ruff,.ruff}.toml',
  '**/tsconfig*.json',
  '**/package.json#{scripts,jest,eslintConfig}',
];
export const DEFAULT_IDLE_MINUTES = 10;
/** Cap on one agent run: long enough for a passing run, short enough to notice one that never ends. */
export const DEFAULT_MAX_MINUTES = 45;
export const DEFAULT_SUMMARY_PATTERN = '^\\s*(?:Test Files\\b|Tests\\b|\\d+ passed\\b|Done:|Failed steps:|Open )';
