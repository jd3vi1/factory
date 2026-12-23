import js from '@eslint/js';
import ts from 'typescript-eslint';

/** What the board's page uses of the browser. */
const browser = ['document', 'window', 'location', 'history', 'navigator', 'fetch', 'localStorage', 'sessionStorage', 'matchMedia', 'addEventListener', 'scrollTo', 'scrollY', 'setTimeout', 'clearTimeout', 'setInterval', 'AbortSignal', 'Event', 'URLSearchParams', 'URL'];

export default ts.config(
  { ignores: ['dist', 'seed', 'node_modules', '.cache', '.worktrees'] }, js.configs.recommended, ...ts.configs.recommended,
  { files: ['templates/ui/*.js'], languageOptions: { globals: Object.fromEntries(browser.map((name) => [name, 'readonly'])) } },
);
