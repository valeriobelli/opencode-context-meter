import type { CompactionConfig, CompactionPressure } from './advice.ts'
import { distribute } from './distribute.ts'
import { formatTokens } from './footer.ts'
import { resolvePressure } from './pressure.ts'
import type { ServerUsage } from './usage.ts'

type ColorRole = { kind: 'bucket'; index: number } | { kind: 'muted' } | { kind: 'faint' }
export type ChartMode = 'added' | 'total' | 'cache'

interface Header {
  model: string
  usage: string
  cacheHit: string
  pressure: CompactionPressure
  suggestion?: string
}

interface Segment {
  key: string
  width: number
  color: ColorRole
}

interface Bar {
  segments: Segment[]
  used: number
  track: number
  marker?: { column: number; label: string; labelStart: number; corner: '┘' | '└' }
}

interface Row {
  key: string
  label: string
  color: ColorRole
  tokens?: number
  percent?: number
  share?: number
  inShare?: number
  items: { label: string; tokens: number }[]
  more?: { count: number; tokens?: number }
}

interface Group {
  name: 'Session' | 'Setup & rules'
  total?: number
  rows: Row[]
}

interface Rows {
  groups: Group[]
  hidden: boolean
  note?: string
  segmentsAllowed: boolean
}

interface Chart {
  columns: { level: number; color: ColorRole; negative: boolean }[]
  cellWidth: number
  gap: number
  left: string
  peak: string
  right: string
  empty: boolean
}

type Bucket = ServerUsage['buckets'][number]
type Step = ServerUsage['steps'][number]

const sessionTable = [
  ['shell', 'Shell'],
  ['codemode', 'Code Mode'],
  ['files', 'Files'],
  ['reasoning', 'Thinking'],
  ['chat', 'Messages'],
  ['agents', 'Subagents'],
  ['media', 'Media'],
  ['compaction', 'Compaction summary'],
  ['notices', 'Notices'],
] as const

const setupTable = [
  ['skills', 'Skills'],
  ['cm_catalog', 'Tool catalog'],
  ['agents_local', 'AGENTS.md'],
  ['mcp', 'MCP instructions'],
  ['baseline', 'System'],
  ['agents_global', 'AGENTS.md (global)'],
] as const

const bucketTable = new Map<string, { label: string; index: number }>(
  [...sessionTable, ...setupTable].map(([id, label], index) => [id, { label, index }]),
)
const muted: ColorRole = { kind: 'muted' }
const faint: ColorRole = { kind: 'faint' }

function orderOf(id: string): number {
  return bucketTable.get(id)?.index ?? bucketTable.size
}

function isSession(id: string): boolean {
  const index = orderOf(id)

  return index < sessionTable.length || index === bucketTable.size
}

function colorFor(id: string | undefined): ColorRole {
  const entry = id === undefined ? undefined : bucketTable.get(id)

  return entry ? { kind: 'bucket', index: entry.index } : muted
}

export function paletteIndex(index: number, size: number): number | undefined {
  return size > 0 ? index % size : undefined
}

function bucketLabel(bucket: Bucket): string {
  if (bucket.id === 'agents_local') {
    return `AGENTS.md (${bucket.count} ${bucket.count === 1 ? 'dir' : 'dirs'})`
  }

  return bucketTable.get(bucket.id)?.label ?? bucket.id
}

function windowLabel(usage: ServerUsage): string {
  const { measured, limit } = usage.window
  const hasSteps = usage.steps.length > 0
  const amount = hasSteps ? formatTokens(measured) : '--'

  if (limit === 0) {
    return amount
  }

  const window = `${amount} / ${formatTokens(limit)}`

  return hasSteps ? `${Math.round((measured / limit) * 100)}% · ${window}` : window
}

function cacheLabel({ input, cacheRead, cacheWrite }: ServerUsage['cache']['session']): string {
  const total = input + cacheRead + cacheWrite

  return total > 0 ? `Cache hit ${((cacheRead / total) * 100).toFixed(2)}%` : 'Cache hit --'
}

function suggestionFor(buckets: Bucket[], pressure: CompactionPressure): string | undefined {
  if (pressure.status !== 'warning' && pressure.status !== 'urgent') {
    return undefined
  }

  const largest = buckets
    .filter((bucket) => isSession(bucket.id) && bucket.tokens > 0)
    .toSorted((a, b) => b.tokens - a.tokens || orderOf(a.id) - orderOf(b.id))[0]

  return (
    largest &&
    `${bucketLabel(largest)} is the largest share of the session; compaction would summarise it.`
  )
}

export function buildHeader(
  usage: ServerUsage,
  fallbackModel: string | undefined,
  config: CompactionConfig | undefined,
): Header {
  const { model, measured, compactionTrigger } = usage.window
  const pressure = resolvePressure({
    tokens: measured,
    trigger: compactionTrigger,
    config,
    limits: undefined,
  })

  return {
    model: model ? `${model.providerID}/${model.id}` : (fallbackModel ?? 'Current model'),
    usage: windowLabel(usage),
    cacheHit: cacheLabel(usage.cache.session),
    pressure,
    suggestion: suggestionFor(usage.buckets, pressure),
  }
}

function inputShare({ inTok, outTok }: Bucket): number | undefined {
  const total = (inTok ?? 0) + (outTok ?? 0)

  return inTok !== undefined && total > 0 ? inTok / total : undefined
}

function moreItems(bucket: Bucket): Row['more'] {
  const count = bucket.count - bucket.items.length

  if (count <= 0) {
    return undefined
  }

  const listed = bucket.items.reduce((total, item) => total + item.tokens, 0)
  const tokens = Math.max(0, bucket.tokens - listed)

  return tokens === 0 ? { count } : { count, tokens }
}

function group(name: Group['name'], rows: Row[], hidden: boolean): Group {
  return {
    name,
    rows,
    total: hidden ? undefined : rows.reduce((sum, row) => sum + (row.tokens ?? 0), 0),
  }
}

function unattributedKey(buckets: Bucket[]): string {
  const ids = new Set(buckets.map((bucket) => bucket.id))
  let key = 'unattributed'

  while (ids.has(key)) {
    key = `:${key}`
  }

  return key
}

function breakdown(buckets: Bucket[], measured: number) {
  const tokens = buckets.map((bucket) => bucket.tokens)
  const sum = tokens.reduce((total, value) => total + value, 0)
  const hidden = measured > 0 && sum / measured > 1.15
  const scaled = measured > 0 && sum > measured && !hidden
  const remainder = Math.max(0, measured - sum)
  const values = scaled ? distribute(tokens, measured) : tokens
  const percents = measured > 0 && !hidden ? distribute([...values, remainder], 100) : []

  return { values, remainder, percents, hidden, basis: hidden ? sum : measured }
}

export function buildRows(usage: ServerUsage): Rows {
  const { measured } = usage.window
  const buckets = usage.buckets.toSorted((a, b) => orderOf(a.id) - orderOf(b.id))
  const { values, remainder, percents, hidden, basis } = breakdown(buckets, measured)
  const session: Row[] = []
  const setup: Row[] = []

  for (const [index, bucket] of buckets.entries()) {
    const tokens = values[index]!

    if (tokens === 0) {
      continue
    }

    const rows = isSession(bucket.id) ? session : setup

    rows.push({
      key: bucket.id,
      label: bucketLabel(bucket),
      color: colorFor(bucket.id),
      tokens: hidden ? undefined : tokens,
      percent: percents[index],
      share: basis > 0 ? tokens / basis : undefined,
      inShare: percents[index] === undefined ? undefined : inputShare(bucket),
      items: bucket.items.map(({ label, tokens }) => ({ label, tokens })),
      more: moreItems(bucket),
    })
  }

  if (remainder > 0) {
    setup.push({
      key: unattributedKey(buckets),
      label: 'Unattributed',
      color: faint,
      tokens: remainder,
      percent: percents[buckets.length],
      share: remainder / measured,
      items: [],
    })
  }

  return {
    groups: [group('Session', session, hidden), group('Setup & rules', setup, hidden)],
    hidden,
    note: hidden
      ? 'The breakdown estimates disagree with the measured usage; values hidden.'
      : undefined,
    segmentsAllowed: !hidden,
  }
}

function markerAt(trigger: number | undefined, limit: number, width: number): Bar['marker'] {
  if (trigger === undefined || trigger <= 0 || trigger >= limit) {
    return undefined
  }

  const column = Math.floor((width * trigger) / limit)
  const label = `compaction ${formatTokens(trigger)}`

  return column >= label.length
    ? { column, label, labelStart: column - label.length, corner: '┘' }
    : { column, label, labelStart: column, corner: '└' }
}

function barSegments(rows: Rows, used: number): Segment[] {
  if (!rows.segmentsAllowed) {
    return []
  }

  const visible = rows.groups.flatMap((group) => group.rows)
  const widths = distribute(
    visible.map((row) => row.tokens ?? 0),
    used,
  )

  return visible.flatMap(({ key, color }, index) => {
    const width = widths[index]!

    return width > 0 ? [{ key, color, width }] : []
  })
}

export function buildBar(usage: ServerUsage, rows: Rows, width: number): Bar | undefined {
  const { measured, limit, compactionTrigger } = usage.window

  if (measured === 0 || limit === 0 || width <= 0) {
    return undefined
  }

  const used = Math.round((width * Math.min(measured, limit)) / limit)

  return {
    used,
    track: width - used,
    segments: barSegments(rows, used),
    marker: markerAt(compactionTrigger, limit, width),
  }
}

function primaryColor(steps: Step[]): ColorRole {
  const totals = new Map<string, number>()

  for (const { primary, delta } of steps) {
    if (primary !== undefined && delta > 0) {
      totals.set(primary, (totals.get(primary) ?? 0) + delta)
    }
  }

  const top = [...totals].toSorted(
    ([a, left], [b, right]) => right - left || orderOf(a) - orderOf(b),
  )[0]

  return colorFor(top?.[0])
}

function columnValue(steps: Step[], mode: ChartMode): number {
  switch (mode) {
    case 'added':
      return steps.reduce((total, step) => total + Math.max(0, step.delta), 0)
    case 'total':
      return steps.at(-1)!.prompt

    case 'cache': {
      const prompts = steps.reduce((total, step) => total + step.prompt, 0)
      const reads = steps.reduce((total, step) => total + step.cacheRead, 0)

      return prompts > 0 ? reads / prompts : 0
    }
  }
}

function chartBin(steps: Step[], count: number, column: number, mode: ChartMode) {
  const start = Math.floor((column * steps.length) / count)
  const end = Math.max(start + 1, Math.floor(((column + 1) * steps.length) / count))
  const bin = steps.slice(start, end)
  const negative = mode === 'added' && bin.reduce((sum, step) => sum + step.delta, 0) < 0

  return { value: columnValue(bin, mode), negative, color: negative ? faint : primaryColor(bin) }
}

function chartLevel(value: number, scale: number): number {
  return value > 0 ? Math.min(24, Math.max(1, Math.round((value / scale) * 24))) : 0
}

function peakLabel(peak: number, mode: ChartMode): string {
  if (mode === 'cache') {
    return `peak ${Math.round(peak * 100)}%`
  }

  return `peak ${mode === 'added' ? '+' : ''}${formatTokens(peak)}`
}

export function buildChart(usage: ServerUsage, mode: ChartMode, width: number): Chart {
  const { steps } = usage
  const count = Math.min(steps.length, width)

  if (count <= 0) {
    return { columns: [], cellWidth: 1, gap: 0, left: '', peak: '', right: '', empty: true }
  }

  const bins = Array.from({ length: count }, (_, column) => chartBin(steps, count, column, mode))
  const scale = bins.slice(count >= 4 ? 1 : 0).reduce((peak, bin) => Math.max(peak, bin.value), 0)
  const cellWidth = Math.max(1, Math.floor(width / count))

  return {
    columns: bins.map(({ value, negative, color }) => ({
      level: negative ? 1 : chartLevel(value, scale),
      negative,
      color,
    })),
    cellWidth,
    gap: cellWidth >= 3 ? 1 : 0,
    left: `#1 · ${formatTokens(steps[0]!.prompt)}`,
    peak: peakLabel(scale, mode),
    right: `#${steps.length} · ${formatTokens(steps.at(-1)!.prompt)}`,
    empty: false,
  }
}

/**
 * The caption under the chart: the first label, the peak and the last label. It spans the drawn
 * chart, widened to fit all three labels within `available` columns, and the peak slides left of
 * centre when the last label would not fit otherwise.
 */
export function chartCaption(
  chart: Pick<Chart, 'columns' | 'cellWidth' | 'left' | 'peak' | 'right'>,
  available: number,
): string {
  const { left, peak, right } = chart
  const minimum = left.length + peak.length + right.length + 2
  const width = Math.min(available, Math.max(chart.columns.length * chart.cellWidth, minimum))
  const center = Math.floor((width - peak.length) / 2)
  const start = Math.max(left.length + 1, Math.min(center, width - right.length - peak.length - 1))
  const end = Math.max(width - right.length, start + peak.length + 1)

  return left.padEnd(start) + peak.padEnd(end - start) + right
}

function nearestKey(
  previous: readonly string[],
  next: ReadonlySet<string>,
  index: number,
): string | undefined {
  for (let distance = 1; distance < previous.length; distance += 1) {
    const after = previous[index + distance]
    const before = previous[index - distance]

    if (after !== undefined && next.has(after)) {
      return after
    }

    if (before !== undefined && next.has(before)) {
      return before
    }
  }

  return undefined
}

export function remapCursor(
  previousKeys: readonly string[],
  nextKeys: readonly string[],
  cursorKey: string | undefined,
): string | undefined {
  if (cursorKey === undefined) {
    return nextKeys[0]
  }

  const next = new Set(nextKeys)

  if (next.has(cursorKey)) {
    return cursorKey
  }

  const index = Math.max(0, previousKeys.indexOf(cursorKey))

  return nearestKey(previousKeys, next, index) ?? nextKeys[Math.min(index, nextKeys.length - 1)]
}
