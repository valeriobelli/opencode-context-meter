import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildBar,
  buildChart,
  buildHeader,
  buildRows,
  chartCaption,
  paletteIndex,
  remapCursor,
  type ChartMode,
} from '../src/core/layout.ts'
import { parseUsage, type ServerUsage } from '../src/core/usage.ts'
import fixture from './fixtures/context-usage-2.6.7.json' with { type: 'json' }

type Bucket = ServerUsage['buckets'][number]
type Step = ServerUsage['steps'][number]

const counts = { input: 0, cacheRead: 0, cacheWrite: 0 }
const bucket = (id: string, tokens: number, fields?: Partial<Bucket>): Bucket => ({
  id,
  tokens,
  count: 0,
  items: [],
  ...fields,
})
const step = (delta: number, fields?: Partial<Step>): Step => ({
  seq: 500,
  prompt: 100,
  cacheRead: 0,
  delta,
  label: '',
  ...fields,
})

function example(buckets: Bucket[] = [], window: Partial<ServerUsage['window']> = {}): ServerUsage {
  return {
    throughSeq: 1000,
    window: { measured: 100, limit: 100, ...window },
    cache: { last: counts, session: counts },
    buckets,
    steps: [step(100)],
  }
}

const rowsFor = (usage: ServerUsage) => buildRows(usage).groups.flatMap((group) => group.rows)
const percentages = (usage: ServerUsage) => rowsFor(usage).map((row) => row.percent)

await test('uses the recorded data for the header and the unattributed remainder', () => {
  const usage = parseUsage(fixture)

  assert.ok(usage)
  const rows = buildRows(usage)
  const header = buildHeader(usage, 'fallback', undefined)

  assert.equal(header.model, 'example/example-model')
  assert.equal(header.usage, '27% · 117.2k / 432.0k')
  assert.equal(header.cacheHit, 'Cache hit 95.29%')
  assert.equal(header.pressure.threshold, 367_200)
  assert.equal(header.pressure.status, 'low')
  assert.equal(rows.hidden, false)
  assert.equal(rows.groups[1]?.rows.at(-1)?.tokens, 13_434)
})

await test('shows model fallbacks, zero cache denominator, and the no-step window', () => {
  const usage = { ...example([], { limit: 200_000 }), steps: [] }
  const header = buildHeader(usage, 'fallback/model', undefined)

  assert.equal(header.model, 'fallback/model')
  assert.equal(header.usage, '-- / 200.0k')
  assert.equal(header.cacheHit, 'Cache hit --')
  assert.equal(header.pressure.status, 'unknown')
  assert.equal(buildHeader(usage, undefined, undefined).model, 'Current model')
  assert.equal(buildHeader(example([], { limit: 0 }), undefined, undefined).usage, '100')
})

await test('suggests the largest Session bucket only under warning or urgent pressure', () => {
  const usage = example([bucket('skills', 80), bucket('shell', 10), bucket('chat', 5)], {
    compactionTrigger: 120,
  })
  const warning = buildHeader(usage, undefined, undefined)

  assert.equal(warning.pressure.status, 'warning')

  assert.equal(
    warning.suggestion,
    'Shell is the largest share of the session; compaction would summarise it.',
  )
  assert.equal(buildHeader(usage, undefined, { auto: false }).pressure.status, 'disabled')
  assert.equal(buildHeader(usage, undefined, { auto: false }).suggestion, undefined)
})

await test('groups rows in palette order, preserves unknown IDs, and uses the directory count', () => {
  const usage = example([
    bucket('mcp', 10),
    bucket('custom', 10),
    bucket('chat', 10),
    bucket('shell', 10),
    bucket('agents_global', 10),
    bucket('baseline', 0),
    bucket('agents_local', 10, { count: 2 }),
  ])
  const rows = buildRows(usage)

  assert.deepEqual(
    rows.groups.map((group) => [group.name, group.total]),
    [
      ['Session', 30],
      ['Setup & rules', 70],
    ],
  )

  assert.deepEqual(
    rowsFor(usage).map((row) => row.label),
    [
      'Shell',
      'Messages',
      'custom',
      'AGENTS.md (2 dirs)',
      'MCP instructions',
      'AGENTS.md (global)',
      'Unattributed',
    ],
  )

  assert.deepEqual(
    rowsFor(usage).map((row) => row.color),
    [
      { kind: 'bucket', index: 0 },
      { kind: 'bucket', index: 4 },
      { kind: 'muted' },
      { kind: 'bucket', index: 11 },
      { kind: 'bucket', index: 12 },
      { kind: 'bucket', index: 14 },
      { kind: 'faint' },
    ],
  )
  assert.equal(paletteIndex(14, 5), 4)
  assert.equal(paletteIndex(14, 0), undefined)
})

await test('adds unattributed tokens and distributes displayed percentages to exactly 100', () => {
  const usage = example([bucket('shell', 50), bucket('chat', 30)])

  assert.deepEqual(
    rowsFor(usage).map((row) => row.tokens),
    [50, 30, 20],
  )
  assert.deepEqual(percentages(usage), [50, 30, 20])

  const thirds = example([bucket('shell', 1), bucket('chat', 1)], { measured: 3 })

  assert.deepEqual(percentages(thirds), [34, 33, 33])
})

await test('uses the singular directory label for one local AGENTS.md directory', () => {
  const usage = example([bucket('agents_local', 100, { count: 1 })])

  assert.equal(rowsFor(usage)[0]?.label, 'AGENTS.md (1 dir)')
})

await test('scales with largest remainders up to and including exactly 115% of measured', () => {
  const scaled = example([bucket('shell', 60), bucket('chat', 50)])
  const boundary = example([bucket('shell', 70), bucket('chat', 45)])

  assert.deepEqual(
    rowsFor(scaled).map((row) => row.tokens),
    [55, 45],
  )

  assert.deepEqual(
    rowsFor(boundary).map((row) => row.tokens),
    [61, 39],
  )
  assert.equal(buildRows(boundary).segmentsAllowed, true)
})

await test('hides numbers above the overshoot boundary and uses shares of the bucket sum', () => {
  const over = example([bucket('shell', 70), bucket('chat', 60)])
  const rows = buildRows(over)
  const [first] = rowsFor(over)

  assert.equal(buildRows(example([bucket('shell', 116)])).hidden, true)
  assert.equal(rows.hidden, true)
  assert.equal(rows.segmentsAllowed, false)

  assert.equal(
    rows.note,
    'The breakdown estimates disagree with the measured usage; values hidden.',
  )
  assert.equal(first?.tokens, undefined)
  assert.equal(first?.percent, undefined)
  assert.equal(first?.share, 70 / 130)
  assert.equal(rows.groups[0]?.total, undefined)
  assert.deepEqual(buildBar(over, rows, 60)?.segments, [])
})

await test('keeps setup tokens with no measured usage but hides bars and percentages', () => {
  const usage = { ...example([bucket('skills', 10)], { measured: 0 }), steps: [] }
  const [row] = rowsFor(usage)

  assert.equal(row?.tokens, 10)
  assert.equal(row?.share, undefined)
  assert.equal(row?.percent, undefined)
  assert.equal(buildBar(usage, buildRows(usage), 60), undefined)
})

await test('shows input share only with a nonzero denominator and a known input count', () => {
  const usage = example([
    bucket('shell', 10, { inTok: 2, outTok: 6 }),
    bucket('codemode', 10, { inTok: 0, outTok: 0 }),
    bucket('files', 10, { inTok: 5 }),
    bucket('chat', 10, { outTok: 5 }),
  ])

  assert.deepEqual(
    rowsFor(usage).map((row) => row.inShare),
    [0.25, undefined, 1, undefined, undefined],
  )
})

await test('omits nonpositive remaining tokens from the contributor count', () => {
  const items = Array.from({ length: 20 }, (_, index) => ({
    id: `${index}`,
    label: `${index}`,
    tokens: 3,
  }))

  for (const tokens of [38, 60]) {
    const [row] = rowsFor(example([bucket('shell', tokens, { count: 25, items })]))

    assert.deepEqual(row?.more, { count: 5 })
  }

  const [row] = rowsFor(example([bucket('shell', 75, { count: 25, items })]))

  assert.deepEqual(row?.more, { count: 5, tokens: 15 })
  assert.equal(row?.items[0]?.tokens, 3)
})

await test('fills the stacked-bar width exactly and omits zero-width segments', () => {
  const usage = example([bucket('shell', 49), bucket('files', 1)], {
    measured: 50,
    compactionTrigger: 80,
  })
  const rows = buildRows(usage)
  const bar = buildBar(usage, rows, 60)

  assert.equal(bar?.used, 30)
  assert.equal(bar?.track, 30)

  assert.equal(
    bar?.segments.reduce((sum, segment) => sum + segment.width, 0),
    30,
  )
  assert.equal(buildBar(usage, rows, 4)?.segments.length, 1)

  const over = example([bucket('shell', 120)], { measured: 120 })
  const full = buildBar(over, buildRows(over), 60)

  assert.equal(full?.used, 60)
  assert.equal(full?.track, 0)
  assert.equal(full?.segments[0]?.width, 60)
  assert.equal(buildBar(example([], { limit: 0 }), rows, 60), undefined)
})

await test('positions and flips the marker, and rejects invalid or out-of-window triggers', () => {
  const usage = example([], { measured: 50, compactionTrigger: 80 })
  const rows = buildRows(usage)

  assert.deepEqual(buildBar(usage, rows, 60)?.marker, {
    column: 48,
    label: 'compaction 80',
    labelStart: 35,
    corner: '┘',
  })

  const early = example([], { measured: 50, compactionTrigger: 5 })

  assert.deepEqual(buildBar(early, rows, 60)?.marker, {
    column: 3,
    label: 'compaction 5',
    labelStart: 3,
    corner: '└',
  })

  for (const compactionTrigger of [0, 100, 101, undefined]) {
    assert.equal(buildBar(example([], { compactionTrigger }), rows, 60)?.marker, undefined)
  }
})

await test('uses the exact column boundaries, per-mode values, and merged primary colours', () => {
  const steps = [
    step(1, { primary: 'chat', prompt: 40, cacheRead: 20 }),
    step(2, { primary: 'chat', prompt: 60, cacheRead: 40 }),
    step(5, { primary: 'shell', prompt: 100, cacheRead: 50 }),
    step(3, { primary: 'files', prompt: 150, cacheRead: 90 }),
    step(2, { primary: 'files', prompt: 30, cacheRead: 24 }),
  ]
  const usage = { ...example(), steps }
  const modes: ChartMode[] = ['added', 'total', 'cache']
  const charts = modes.map((mode) => buildChart(usage, mode, 2))
  const [added, total, cache] = charts

  assert.deepEqual(
    added?.columns.map((column) => column.level),
    [7, 24],
  )

  assert.deepEqual(
    total?.columns.map((column) => column.level),
    [24, 12],
  )

  assert.deepEqual(
    cache?.columns.map((column) => column.level),
    [24, 23],
  )

  assert.deepEqual(
    added?.columns.map((column) => column.color),
    [
      { kind: 'bucket', index: 4 },
      { kind: 'bucket', index: 0 },
    ],
  )

  assert.deepEqual(
    charts.map((chart) => chart.peak),
    ['peak +10', 'peak 60', 'peak 60%'],
  )
  assert.equal(added?.left, '#1 · 40')
  assert.equal(added?.right, '#5 · 30')
})

await test('stretches chart cells to the width and adds a gap only for cells at least three wide', () => {
  const cases = [
    { steps: 12, columns: 12, cellWidth: 6, gap: 1 },
    { steps: 200, columns: 80, cellWidth: 1, gap: 0 },
    { steps: 30, columns: 30, cellWidth: 2, gap: 0 },
  ]

  for (const { steps, columns, cellWidth, gap } of cases) {
    const usage = { ...example(), steps: Array.from({ length: steps }, () => step(10)) }
    const chart = buildChart(usage, 'added', 80)

    assert.equal(chart.columns.length, columns)
    assert.equal(chart.cellWidth, cellWidth)
    assert.equal(chart.gap, gap)
  }
})

await test('excludes and caps the first column at four columns, but includes it at three', () => {
  const steps = [100_000, 10, 20, 30].map((delta) => step(delta))
  const four = buildChart({ ...example(), steps }, 'added', 10)
  const three = buildChart({ ...example(), steps: steps.slice(0, 3) }, 'added', 10)

  assert.deepEqual(
    four.columns.map((column) => column.level),
    [24, 8, 16, 24],
  )
  assert.equal(four.peak, 'peak +30')

  assert.deepEqual(
    three.columns.map((column) => column.level),
    [24, 1, 1],
  )
  assert.equal(three.peak, 'peak +100.0k')
})

await test('draws a faint minimum block for net-negative added columns and handles zero prompt', () => {
  const steps = [step(4, { primary: 'shell', prompt: 0 }), step(-5, { primary: 'chat', prompt: 0 })]
  const usage = { ...example(), steps }

  assert.deepEqual(buildChart(usage, 'added', 1).columns, [
    { level: 1, negative: true, color: { kind: 'faint' } },
  ])

  assert.deepEqual(buildChart(usage, 'cache', 1).columns, [
    { level: 0, negative: false, color: { kind: 'bucket', index: 0 } },
  ])
  assert.equal(buildChart({ ...usage, steps: [] }, 'added', 60).empty, true)
})

await test('preserves the cursor by ID and moves it to the nearest surviving row', () => {
  assert.equal(remapCursor(['a', 'b', 'c'], ['c', 'a', 'b'], 'b'), 'b')
  assert.equal(remapCursor(['a', 'b', 'c'], ['c', 'a'], 'b'), 'c')
  assert.equal(remapCursor(['a', 'b', 'c', 'd'], ['a', 'd'], 'b'), 'a')
  assert.equal(remapCursor(['a', 'b', 'c'], ['new'], 'b'), 'new')
  assert.equal(remapCursor([], ['a'], undefined), 'a')
  assert.equal(remapCursor(['a'], [], 'a'), undefined)
})

await test('lays the chart caption out within the dialog width, not the drawn chart width', () => {
  const labels = { left: '#1 · 100', peak: 'peak +10', right: '#19 · 100.0k' }
  const column = { level: 1, color: { kind: 'muted' } as const, negative: false }
  const narrow = { columns: Array.from({ length: 19 }, () => column), cellWidth: 1, ...labels }
  const wide = { columns: Array.from({ length: 4 }, () => column), cellWidth: 20, ...labels }

  assert.equal(chartCaption(narrow, 37), '#1 · 100 peak +10 #19 · 100.0k')
  assert.equal(chartCaption(wide, 80).length, 80)
  assert.equal(chartCaption(wide, 80).indexOf('peak +10'), 36)
})
