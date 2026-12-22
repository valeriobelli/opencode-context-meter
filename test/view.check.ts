import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fallbackModelRef,
  footerLabel,
  loadReport,
  meter,
  nextReportRequest,
  pageMarkdown,
  reportPanel,
  resolveUsage,
  sessionUsageMessages,
  settleReport,
  shouldStartReportLoad,
  type ReportPages,
  type ReportSource,
  type ViewMessage,
} from '../src/core/view.ts'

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
  readServerMessages: async () => messages,
  cachedMessages: () => messages,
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

await test('falls back to cached messages when the server read fails', async () => {
  const pages = await loadReport(
    source([assistant(2, 49_000)], {
      readServerMessages: async () => {
        throw new Error('offline')
      },
    }),
  )

  // The cached messages still produce usage, but the snapshot cannot be verified.
  assert.equal(pages, null)
})

await test('fails with the server error when the read fails and there is no message cache', async () => {
  const report = loadReport(
    source([assistant(2, 49_000)], {
      readServerMessages: async () => {
        throw new Error('HTTP 403')
      },
      cachedMessages: undefined,
    }),
  )

  await assert.rejects(report, { message: 'HTTP 403' })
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

const request = (sessionKey: string, step: string, refresh = 0) => ({ sessionKey, step, refresh })

await test('keeps the request while nothing changed', () => {
  const previous = request('a', 's1')

  assert.equal(nextReportRequest(previous, request('a', 's1'), false), previous)
})

await test('reloads once a new step reports usage and the session is idle', () => {
  const next = request('a', 's2')

  assert.equal(nextReportRequest(request('a', 's1'), next, false), next)
})

await test('does not reload for every step while the session runs', () => {
  const previous = request('a', 's1')

  assert.equal(nextReportRequest(previous, request('a', 's2'), true), previous)
})

await test('reloads on a session switch or a refresh, even while running', () => {
  const other = request('b', 's1')
  const refreshed = request('a', 's1', 1)

  assert.equal(nextReportRequest(request('a', 's1'), other, true), other)
  assert.equal(nextReportRequest(request('a', 's1'), refreshed, true), refreshed)
  assert.equal(nextReportRequest(undefined, other, true), other)
})

await test('does not restart the first load on session events while it is still running', () => {
  const first = request('a', 's1')

  assert.equal(
    shouldStartReportLoad({ latest: undefined, loading: true, failed: false }, first, first),
    false,
  )
})

await test('loads when no report exists yet, and not again once a report exists', () => {
  const first = request('a', 's1')

  assert.equal(
    shouldStartReportLoad({ latest: undefined, loading: false, failed: false }, first, first),
    true,
  )

  assert.equal(
    shouldStartReportLoad({ latest: {}, loading: false, failed: false }, first, first),
    false,
  )
})

await test('after a failure, retries on a new step or a refresh but not on an unrelated session event', () => {
  const failed = { latest: undefined, loading: false, failed: true }
  const first = request('a', 's1')

  assert.equal(shouldStartReportLoad(failed, first, first), false)
  assert.equal(shouldStartReportLoad(failed, first, request('a', 's2')), true)
  assert.equal(shouldStartReportLoad(failed, first, request('a', 's1', 1)), true)
})

const pages = { Overview: { categories: [], notes: [] } } as unknown as ReportPages

await test('keeps the previous complete report when a reload cannot be verified', () => {
  const previous = settleReport(undefined, 'a', pages)

  assert.deepEqual(previous, { sessionKey: 'a', pages, stale: false })
  assert.deepEqual(settleReport(previous, 'a', null), { sessionKey: 'a', pages, stale: true })
})

await test("never keeps another session's report", () => {
  const previous = settleReport(undefined, 'a', pages)

  assert.deepEqual(settleReport(previous, 'b', null), {
    sessionKey: 'b',
    pages: null,
    stale: false,
  })

  assert.deepEqual(settleReport(undefined, 'b', null), {
    sessionKey: 'b',
    pages: null,
    stale: false,
  })
})

void test('sessionUsageMessages maps desktop session usage to prompt tokens and its model', () => {
  const messages = sessionUsageMessages({
    usage: { input: 1_000, cacheRead: 4_000, cacheWrite: 500 },
    usageProviderId: 'anthropic',
    usageModelId: 'claude-x',
    usageCreated: 42,
  })
  const usage = resolveUsage(messages, models, undefined)

  assert.equal(usage.promptTokens, 5_500)
  assert.equal(usage.contextLimit, 200_000)
  assert.equal(messages[0]?.time.created, 42)
})

void test('sessionUsageMessages is empty before usage, so the fallback model applies', () => {
  assert.deepEqual(sessionUsageMessages({}), [])
  assert.deepEqual(sessionUsageMessages({ usage: { input: 1, cacheRead: 0, cacheWrite: 0 } }), [])
})

void test('fallbackModelRef prefers the composer model, then the session model', () => {
  const session = { providerId: 'openai', modelId: 'gpt-y' }

  assert.deepEqual(fallbackModelRef({ providerId: 'anthropic', modelId: 'claude-x' }, session), {
    providerID: 'anthropic',
    modelID: 'claude-x',
  })
  assert.deepEqual(fallbackModelRef(null, session), { providerID: 'openai', modelID: 'gpt-y' })
  assert.equal(fallbackModelRef(undefined, {}), undefined)
})

void test('reportPanel shows a loader first, then pages with their notices', () => {
  const pages = { Overview: { categories: [], notes: [] } } as unknown as ReportPages

  assert.deepEqual(reportPanel(undefined, false, true), {
    notices: [],
    loader: true,
    pages: undefined,
  })

  assert.deepEqual(reportPanel(undefined, true, false), {
    notices: ['failed'],
    loader: false,
    pages: undefined,
  })

  assert.deepEqual(reportPanel(undefined, true, true), {
    notices: [],
    loader: true,
    pages: undefined,
  })

  assert.deepEqual(reportPanel({ sessionKey: 's', pages: null, stale: false }, false, false), {
    notices: ['changed'],
    loader: false,
    pages: undefined,
  })

  assert.deepEqual(reportPanel({ sessionKey: 's', pages, stale: true }, true, true), {
    notices: ['stale'],
    loader: false,
    pages,
  })
})
