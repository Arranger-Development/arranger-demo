import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

export default [
  {
    ignores: [
      'dist', '.vite', '.worktrees', 'output/**', 'outputs/**',
      '.codex-ringo-bp-build-v1/**',
      '.codex-ringo-bp-professional-v1/**',
      '.codex-ringo-bp.*/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
    },
  },
  {
    files: ['tests/**/*.js', 'server/**/*.js', 'scripts/**/*.js', 'scripts/check-gs-soundfont.mjs'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },
];
