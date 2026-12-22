import js from '@eslint/js';
import ts from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...ts.configs.recommended.map(config => ({ ...config, files: ['**/*.ts', '**/*.tsx'] })),
  { files: ['**/*.js', '**/*.mjs'], languageOptions: { globals: Object.fromEntries(
    'require process console Buffer fetch Response AbortSignal setTimeout clearTimeout setInterval clearInterval URL global jest beforeAll afterAll test expect'.split(' ').map(name => [name, 'readonly']),
  ) } },
];
