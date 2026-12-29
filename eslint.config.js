import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

// The dependency rule (DESIGN.md §2) is enforced here, not by convention:
// core imports nothing platform-specific; ui never touches Tauri or browser storage.
const coreForbidden = {
  paths: [
    { name: 'react', message: 'packages/core must not depend on UI frameworks.' },
    { name: 'react-dom', message: 'packages/core must not depend on UI frameworks.' },
  ],
  patterns: [
    {
      group: ['react/*', 'react-dom/*'],
      message: 'packages/core must not depend on UI frameworks.',
    },
    { group: ['@tauri-apps/*'], message: 'packages/core must not depend on Tauri.' },
    {
      group: ['node:*', 'fs', 'path', 'os', 'child_process'],
      message: 'packages/core must not use Node APIs.',
    },
    {
      group: ['@azu/storage-sqlite', '@azu/ui', '@azu/*-app'],
      message: 'core is the innermost layer.',
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-types/**',
      '**/node_modules/**',
      '**/target/**',
      '**/target-gnullvm/**',
      '**/gen/**',
      // Served as-is to the browser, outside the TypeScript project.
      'apps/web/public/**',
      'apps/desktop-mobile/public/**',
      'site/**',
      'coverage/**',
      '.claude/**',
      '.agents/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', coreForbidden],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'core is platform-free.' },
        { name: 'document', message: 'core is platform-free.' },
        { name: 'localStorage', message: 'core is platform-free.' },
        { name: 'crypto', message: 'Use IdPort for randomness (DESIGN.md §2).' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'Date', property: 'now', message: 'Use ClockPort (DESIGN.md §2).' },
        { object: 'Math', property: 'random', message: 'Use IdPort (DESIGN.md §2).' },
      ],
    },
  },
  {
    files: ['packages/storage-sqlite/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['react', 'react/*', 'react-dom', 'react-dom/*'],
              message: 'storage has no UI.',
            },
            {
              group: ['@tauri-apps/*'],
              message: 'storage talks to SQLite through SqliteExecutor only.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['@tauri-apps/*'], message: 'ui gets platform adapters injected by the app.' },
            {
              group: ['@azu/storage-sqlite'],
              message: 'ui reaches storage through core ports only.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'localStorage', message: 'No browser storage in ui (DESIGN.md §2).' },
        { name: 'indexedDB', message: 'No browser storage in ui (DESIGN.md §2).' },
      ],
    },
  },
  {
    // Tests may assert what they just arranged.
    files: ['**/tests/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-misused-spread': 'off',
    },
  },
  {
    files: ['**/*.config.{js,ts}', 'eslint.config.js', '**/scripts/**/*.{js,mjs}'],
    ...tseslint.configs.disableTypeChecked,
  },
);
