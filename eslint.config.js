import js from '@eslint/js';
import ts from 'typescript-eslint';
export default ts.config({ ignores: ['dist', 'seed', 'node_modules', '.cache', '.worktrees'] }, js.configs.recommended, ...ts.configs.recommended);
