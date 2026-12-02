import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  footerLabel,
  loadReport,
  meter,
  pageMarkdown,
  resolveUsage,
  type ReportSource,
  type ViewMessage,
} from '../src/view.ts'

const models = [
  { providerID: 'anthropic', id: 'claude-x', modelID: 'claude-x', limit: { context: 200_000 } },
  { providerID: 'openai', id: 'alias', modelID: 'gpt-y', limit: { context: 100_000 } },
]

const user = (created: number, text: string): ViewMessage => ({
  type: 'user',
  text,
  time: { created },
})

const assistant = (created: number, input: number, modelID = 'claude-x'): ViewMessage => ({
  type: 'assistant',
  tokens: { input, cache: { read: 1000, write: 0 } },
  model: { providerID: 'anthropic', modelID },
  time: { created },
})

await test('resolves usage and limits from the latest assistant model', () => {
  const usage = resolveUsage([user(1, 'hi'), assistant(2, 49_000)], models, undefined)

  assert.equal(usage.promptTokens, 50_000)
  assert.equal(usage.contextLimit, 200_000)
  assert.equal(usage.modelLabel, 'anthropic/claude-x')
})

await test('falls back to the selected model before any usage is reported', () => {
  const usage = resolveUsage([user(1, 'hi')], models, { providerID: 'openai', id: 'gpt-y' })

  assert.equal(usage.promptTokens, undefined)
  assert.equal(usage.contextLimit, 100_000)
  assert.equal(usage.modelLabel, 'openai/gpt-y')
})

await test('keeps provider-qualified model ids and tolerates unknown models', () => {
  assert.equal(
    resolveUsage([], models, { providerID: 'openai', modelID: 'openai/gpt-z' }).modelLabel,
    'openai/gpt-z',
  )
  assert.equal(resolveUsage([], models, { providerID: 'openai' }).modelLabel, 'openai')
  assert.equal(resolveUsage([], models, { providerID: 'openai' }).contextLimit, undefined)
  assert.equal(resolveUsage([], undefined, undefined).modelLabel, undefined)
})

await test('labels the meter with percent, bar and pressure', () => {
  const low = meter(resolveUsage([assistant(2, 49_000)], models, undefined), {})
  const urgent = meter(resolveUsage([assistant(2, 169_000)], models, undefined), {})
  const unknown = meter(resolveUsage([], models, undefined), {})

  assert.equal(footerLabel(low.report, low.pressure), 'ctx 25% ▰▰▱▱▱▱▱▱ low')
  assert.equal(urgent.pressure.status, 'urgent')
  assert.equal(footerLabel(unknown.report, unknown.pressure), 'ctx --')
})

await test('shows raw tokens when the model limit is unknown', () => {
  const { report, pressure } = meter(
    resolveUsage([assistant(2, 11_000, 'missing')], models, undefined),
    {},
  )

  assert.equal(footerLabel(report, pressure), 'ctx 12.0k unknown')
})

const source = (
  messages: readonly ViewMessage[],
  overrides: Partial<ReportSource<ViewMessage>> = {},
): ReportSource<ViewMessage> => ({
  readMessages: async () => messages,
  readServerMessages: async () => messages,
  models: () => models,
  fallbackModel: () => undefined,
  readConfig: async () => [],
  readSnapshot: async () => null,
  status: () => 'idle',
  ...overrides,
})

await test('loads an overview without a server snapshot', async () => {
  const pages = await loadReport(source([user(1, 'x'.repeat(400)), assistant(2, 49_000)]))

  assert.ok(pages)
  assert.match(pages.Overview.summary ?? '', /^anthropic\/claude-x · 50\.0k \/ 200\.0k \(25%\)/)
  assert.match(pages.Overview.summary ?? '', /Compaction pressure: low/)
  assert.ok(pages.Overview.notes.some((note) => note.startsWith('Server snapshot unavailable')))
})

await test('reports a missing model limit in the overview', async () => {
  const pages = await loadReport(source([assistant(2, 9000, 'missing')]))

  assert.match(pages?.Overview.summary ?? '', /10\.0k prompt tokens \(model limit unavailable\)/)
})

await test('returns null when the session changes while loading', async () => {
  let reads = 0
  const pages = await loadReport(
    source([assistant(2, 49_000)], {
      readServerMessages: async () => (++reads > 1 ? [] : [assistant(2, 49_000)]),
    }),
  )

  assert.equal(pages, null)
})

await test('renders a page as Markdown with escaped contributor names', () => {
  const markdown = pageMarkdown({
    summary: 'line one\nline two',
    categories: [
      { name: 'Skills', value: '~1.0k · 25%', items: [{ name: 'a|b', value: '~400' }] },
      { name: 'Conversation', value: '~2.0k · 50%', items: [] },
    ],
    notes: ['estimated'],
  })

  assert.equal(
    markdown,
    [
      'line one  \nline two',
      '**Skills** · ~1.0k · 25%\n\n| Contributor | Tokens |\n| --- | ---: |\n| a\\|b | ~400 |',
      '**Conversation** · ~2.0k · 50%',
      '_estimated_',
    ].join('\n\n'),
  )
})
