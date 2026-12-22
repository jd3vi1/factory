import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['dist', 'seed', 'node_modules', '.cache', '.worktrees'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  // Plain Node scripts, such as the stub agent in the tests.
  { files: ['**/*.mjs'], languageOptions: { globals: { console: 'readonly', process: 'readonly', setTimeout: 'readonly' } } },
);
