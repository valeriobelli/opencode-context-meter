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
  // Layering: core is pure and shared; tui uses core.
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
      files: ['src/tui/**'],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            patterns: [{ group: ['../**', '!../core/**'], message: 'tui may import only core.' }],
          },
        ],
      },
    },
  ],
})
