import { defineConfig } from 'oxlint'

export default defineConfig({
  plugins: ['typescript', 'unicorn', 'oxc'],
  jsPlugins: ['@stylistic/eslint-plugin'],
  categories: {
    correctness: 'error',
    perf: 'error',
  },
  options: {
    typeAware: true,
  },
  env: {
    builtin: true,
  },
  rules: {
    curly: ['error', 'all'],
    'no-else-return': 'error',
    '@stylistic/padding-line-between-statements': [
      'error',
      { blankLine: 'always', next: 'return', prev: '*' },
      { blankLine: 'always', next: '*', prev: ['const', 'let'] },
      { blankLine: 'any', next: ['const', 'let'], prev: ['const', 'let'] },
      { blankLine: 'always', next: ['multiline-expression', 'block-like'], prev: '*' },
      { blankLine: 'always', next: '*', prev: 'block-like' },
    ],
  },
  // Layering: core is pure and shared; server, tui and gui each use core and never one another,
  // except that tui needs the server's RPC definition to call it.
  overrides: [
    {
      files: ['src/core/**'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { regex: '^([^.]|\\.\\.)', message: 'core imports only other core modules.' },
            ],
          },
        ],
      },
    },
    {
      files: ['src/server/**'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { regex: '^\\.\\./(tui|gui)(/|$)', message: 'server must not import tui or gui.' },
            ],
          },
        ],
      },
    },
    {
      files: ['src/tui/**'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { regex: '^\\.\\./gui(/|$)', message: 'tui must not import gui.' },
              {
                group: ['../server', '../server/*', '!../server/rpc.ts'],
                message: 'tui may import only server/rpc.',
              },
            ],
          },
        ],
      },
    },
    {
      files: ['src/gui/**'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [
              { regex: '^\\.\\./(tui|server)(/|$)', message: 'gui must not import tui or server.' },
            ],
          },
        ],
      },
    },
  ],
})
