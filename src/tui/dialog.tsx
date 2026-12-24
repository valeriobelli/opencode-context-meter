// @jsxImportSource @opentui/solid
import type { Context } from '@opencode/plugin/tui/context'
import { useTerminalDimensions, type ScrollBoxProps } from '@opentui/solid'
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js'
import type { CompactionConfig } from '../core/advice'
import { canCopy, exportDocument } from '../core/export'
import { formatTokens, pressureFeedback } from '../core/footer'
import {
  buildBar,
  buildChart,
  buildHeader,
  buildRows,
  paletteIndex,
  remapCursor,
  type ChartMode,
} from '../core/layout'
import type { ServerUsage } from '../core/usage'
import { saveExportFile } from './export-file'
import type { UsageStore } from './usage-store'

export const DIALOG_TITLE = 'Context usage'

type Theme = Context['theme']
type Row = ReturnType<typeof buildRows>['groups'][number]['rows'][number]
type Bar = NonNullable<ReturnType<typeof buildBar>>
type View = ReturnType<UsageStore<ServerUsage>['dialogView']>

interface DialogProps {
  context: Context
  store: UsageStore<ServerUsage>
  sessionID: string
  version: () => number
  modelLabel: () => string | undefined
  loadConfig: () => CompactionConfig | undefined
}

const modes: readonly ChartMode[] = ['added', 'total', 'cache']
const modeLabels = { added: 'Added', total: 'Total', cache: 'Cache' }
const blocks = ' ▁▂▃▄▅▆▇'
const rowID = (key: string) => `context-meter-row:${key}`

function colorFor(theme: Theme, color: Row['color']) {
  if (color.kind !== 'bucket') {
    return theme.text[color.kind]
  }

  const index = paletteIndex(color.index, theme.categorical.length)

  return index === undefined ? theme.text.muted : theme.categorical[index]![500]
}

function refreshNote(view: NonNullable<View>): string | undefined {
  if (view.updating) {
    return 'updating…'
  }

  if (view.refreshFailed && view.lastUpdated) {
    return `Last updated ${view.lastUpdated.toLocaleTimeString()}; refresh failed`
  }

  return undefined
}

function UsageHeader(props: {
  theme: Theme
  header: ReturnType<typeof buildHeader>
  running: boolean
  view: NonNullable<View>
}) {
  const { theme } = props

  const pressureColor = () => {
    const feedback = pressureFeedback[props.header.pressure.status]

    return feedback ? theme.text.feedback[feedback].base : theme.text.muted
  }

  return (
    <box>
      <text fg={theme.text.base}>
        <b>Context · {props.header.model}</b>
      </text>
      <box flexDirection="row" flexWrap="wrap">
        <text fg={theme.text.base}>
          {props.header.usage} · {props.header.cacheHit} ·{' '}
        </text>
        <text fg={pressureColor()}>Pressure {props.header.pressure.status}</text>
      </box>
      <Show when={props.header.suggestion}>
        <text fg={pressureColor()}>{props.header.suggestion}</text>
      </Show>
      <Show when={props.running}>
        <text fg={theme.text.muted}>Values as of the last completed step</text>
      </Show>
      <Show when={refreshNote(props.view)}>
        <text fg={theme.text.muted}>{refreshNote(props.view)}</text>
      </Show>
    </box>
  )
}

interface PaintRun {
  text: string
  fg?: ReturnType<typeof colorFor>
  bg?: ReturnType<typeof colorFor>
}

function PaintLine(props: { runs: PaintRun[] }) {
  return (
    <box flexDirection="row">
      <For each={props.runs}>
        {(run) => (
          <text fg={run.fg} bg={run.bg} width={run.text.length} flexShrink={0} wrapMode="none">
            {run.text}
          </text>
        )}
      </For>
    </box>
  )
}

function barParts(theme: Theme, bar: Bar) {
  const segments: PaintRun[] = bar.segments.map(({ width, color }) => ({
    text: ' '.repeat(width),
    bg: colorFor(theme, color),
  }))

  if (segments.length === 0) {
    segments.push({ text: ' '.repeat(bar.used), bg: theme.text.muted })
  }

  segments.push({ text: '·'.repeat(bar.track), fg: theme.text.faint })
  const column = bar.marker ? bar.marker.column : -1
  let offset = 0

  return segments
    .flatMap((run) => {
      const { text } = run
      const marker = column - offset

      offset += text.length

      if (marker < 0 || marker >= text.length) {
        return [run]
      }

      return [
        { ...run, text: text.slice(0, marker) },
        { text: '│', fg: theme.text.muted },
        { ...run, text: text.slice(marker + 1) },
      ]
    })
    .filter(({ text }) => text.length > 0)
}

function StackedBar(props: { theme: Theme; bar: Bar }) {
  return (
    <box>
      <PaintLine runs={barParts(props.theme, props.bar)} />
      <Show when={props.bar.marker}>
        {(marker) => (
          <text fg={props.theme.text.muted} wrapMode="none" height={1}>
            {' '.repeat(marker().labelStart)}
            {marker().corner === '┘' ? `${marker().label}┘` : `└${marker().label}`}
          </text>
        )}
      </Show>
    </box>
  )
}

function chartCaption(chart: ReturnType<typeof buildChart>, width: number) {
  const center = Math.floor((width - chart.peak.length) / 2)
  const end = width - chart.right.length
  const peak = Math.max(center, chart.left.length + 1)

  return (
    chart.left.padEnd(peak) +
    chart.peak.padEnd(Math.max(end - peak, chart.peak.length + 1)) +
    chart.right
  )
}

function appendRun(runs: PaintRun[], run: PaintRun) {
  const previous = runs.at(-1)

  if (previous && previous.fg === run.fg && previous.bg === run.bg) {
    previous.text += run.text
  } else {
    runs.push(run)
  }
}

function chartFill(theme: Theme, color: Row['color'], eighths: number, width: number): PaintRun {
  if (eighths === 0) {
    return { text: ' '.repeat(width) }
  }

  const ink = colorFor(theme, color)

  return eighths === 8
    ? { text: ' '.repeat(width), bg: ink }
    : { text: blocks.charAt(eighths).repeat(width), fg: ink }
}

function chartRuns(theme: Theme, chart: ReturnType<typeof buildChart>, row: number): PaintRun[] {
  const runs: PaintRun[] = []
  const width = chart.cellWidth - chart.gap
  const gap = ' '.repeat(chart.gap)

  for (const column of chart.columns) {
    const eighths = Math.max(0, Math.min(8, column.level - 8 * row))

    appendRun(runs, chartFill(theme, column.color, eighths, width))

    if (gap) {
      appendRun(runs, { text: gap })
    }
  }

  return runs
}

function Chart(props: { theme: Theme; chart: ReturnType<typeof buildChart>; mode: ChartMode }) {
  const { theme } = props
  const drawnWidth = () => props.chart.columns.length * props.chart.cellWidth

  return (
    <box>
      <box flexDirection="row" flexWrap="wrap" justifyContent="space-between">
        <text fg={theme.text.base}>
          <b>Added over time</b>
        </text>
        <box flexDirection="row" gap={1}>
          <For each={modes}>
            {(mode) => (
              <text fg={mode === props.mode ? theme.text.base : theme.text.muted}>
                {mode === props.mode ? `‹ ${modeLabels[mode]} ›` : modeLabels[mode]}
              </text>
            )}
          </For>
        </box>
      </box>
      <Show when={!props.chart.empty} fallback={<text fg={theme.text.muted}>No steps yet</text>}>
        <For each={[2, 1, 0]}>
          {(row) => <PaintLine runs={chartRuns(theme, props.chart, row)} />}
        </For>
        <text fg={theme.text.muted} width={drawnWidth()} wrapMode="none" truncate>
          {chartCaption(props.chart, drawnWidth())}
        </text>
      </Show>
    </box>
  )
}

function MiniBar(props: {
  theme: Theme
  fg: ReturnType<typeof colorFor>
  width: number
  share: number
}) {
  const filled = () => Math.round(props.width * props.share)

  return (
    <box flexDirection="row" flexShrink={0}>
      <text fg={props.fg} wrapMode="none">
        {'━'.repeat(filled())}
      </text>
      <text fg={props.theme.text.faint} wrapMode="none">
        {'─'.repeat(props.width - filled())}
      </text>
    </box>
  )
}

function Contributors(props: { theme: Theme; row: Row }) {
  return (
    <box paddingLeft={4}>
      <For each={props.row.items}>
        {(item) => (
          <box flexDirection="row" gap={1} justifyContent="space-between">
            <text fg={props.theme.text.muted} wrapMode="word" flexShrink={1}>
              {item.label}
            </text>
            <text fg={props.theme.text.muted} flexShrink={0}>
              {formatTokens(item.tokens)}
            </text>
          </box>
        )}
      </For>
      <Show when={props.row.more}>
        {(more) => (
          <text fg={props.theme.text.muted}>
            +{more().count} more
            {more().tokens === undefined ? '' : ` · ${formatTokens(more().tokens!)}`}
          </text>
        )}
      </Show>
    </box>
  )
}

function BucketRow(props: {
  theme: Theme
  row: Row
  selected: boolean
  expanded: boolean
  width: number
}) {
  const { theme, row } = props
  const fg = colorFor(theme, row.color)
  const arrow = () => (row.items.length ? (props.expanded ? '▾' : '▸') : ' ')

  return (
    <box>
      <box id={rowID(row.key)} flexDirection="row" gap={1}>
        <text
          fg={props.selected ? theme.text.action.primary.base : theme.text.muted}
          flexShrink={0}
        >
          {props.selected ? '›' : ' '}
          {arrow()}
        </text>
        <text fg={fg} flexGrow={1} flexShrink={1} minWidth={3} wrapMode="none" truncate>
          {row.label}
        </text>
        <Show when={row.share !== undefined}>
          <MiniBar theme={theme} fg={fg} width={props.width} share={row.share!} />
        </Show>
        <Show when={row.inShare !== undefined}>
          <text fg={theme.text.muted} flexShrink={0}>
            {`${Math.round(row.inShare! * 100)}% in`.padStart(7)}
          </text>
        </Show>
        <Show when={row.tokens !== undefined}>
          <text fg={theme.text.base} flexShrink={0}>
            {formatTokens(row.tokens!).padStart(6)}
          </text>
        </Show>
        <Show when={row.percent !== undefined}>
          <text fg={theme.text.muted} flexShrink={0}>
            {`${row.percent}%`.padStart(4)}
          </text>
        </Show>
      </box>
      <Show when={props.expanded && row.items.length > 0}>
        <Contributors theme={theme} row={row} />
      </Show>
    </box>
  )
}

function BucketGroups(props: {
  theme: Theme
  rows: ReturnType<typeof buildRows>
  cursor: string | undefined
  expanded: ReadonlySet<string>
  width: number
}) {
  const { theme } = props

  return (
    <box gap={1}>
      <For each={props.rows.groups.filter((group) => group.rows.length > 0)}>
        {(group) => (
          <box>
            <box flexDirection="row" justifyContent="space-between">
              <text fg={theme.text.base}>
                <b>{group.name}</b>
              </text>
              <Show when={group.total !== undefined}>
                <text fg={theme.text.base}>{formatTokens(group.total!)}</text>
              </Show>
            </box>
            <For each={group.rows}>
              {(row) => (
                <BucketRow
                  theme={theme}
                  row={row}
                  selected={props.cursor === row.key}
                  expanded={props.expanded.has(row.key)}
                  width={Math.min(24, Math.max(1, props.width - 30))}
                />
              )}
            </For>
          </box>
        )}
      </For>
      <Show when={props.rows.note}>
        <text fg={theme.text.muted}>{props.rows.note}</text>
      </Show>
    </box>
  )
}

function StatusMessage(props: { theme: Theme; view: View }) {
  const messages = {
    loading: 'Loading…',
    failed: "Couldn't load context usage.",
    unsupported:
      "Context usage isn't available from this OpenCode version (the experimental API changed).",
    ready: '',
  }

  return (
    <box>
      <text fg={props.theme.text.base}>
        <b>{DIALOG_TITLE}</b>
      </text>
      <text fg={props.theme.text.muted}>{messages[props.view?.state ?? 'loading']}</text>
    </box>
  )
}

function unmodifiedKey(event: Parameters<NonNullable<ScrollBoxProps['onKeyDown']>>[0]) {
  return !event.ctrl && !event.meta && !event.option
}

const exportErrors = {
  file: "Couldn't save context usage.",
  clipboard: 'Clipboard copy failed. Use e to save a file',
}

async function loadExport(context: Context, sessionID: string, now: Date, view: View) {
  if (!view || (view.state !== 'ready' && view.state !== 'unsupported')) {
    context.ui.toast.show({ message: 'Nothing to export yet' })

    return undefined
  }

  const rawResult = await context.client.experimental.session
    .contextRaw({ sessionID })
    .then((raw) => ({ raw }))
    .catch((error: unknown) => ({
      rawError: error instanceof Error ? error.message : String(error),
    }))

  return exportDocument({
    now,
    usage: view.info,
    unrecognised: view.state === 'unsupported',
    ...rawResult,
  })
}

function copyExport(context: Context, document: Record<string, unknown>) {
  const { renderer } = context
  const { toast } = context.ui
  const text = JSON.stringify(document)

  if (!canCopy(text) || !renderer.isOsc52Supported()) {
    toast.show({ variant: 'warning', message: 'Clipboard copy unavailable. Use e to save a file' })

    return
  }

  if (!renderer.copyToClipboardOSC52(text)) {
    toast.show({ variant: 'error', message: exportErrors.clipboard })

    return
  }

  toast.show({
    variant: 'success',
    message: 'Copied to clipboard. If nothing arrived, use e to save a file',
  })
}

async function saveExport(
  context: Context,
  sessionID: string,
  now: Date,
  document: Record<string, unknown>,
) {
  const path = await saveExportFile(sessionID, now, JSON.stringify(document, null, 2))
  const missing = 'rawError' in document ? ' (raw part is missing)' : ''

  context.ui.toast.show({ variant: 'success', message: `Saved context usage to ${path}${missing}` })
}

async function exportUsage(
  context: Context,
  sessionID: string,
  view: View,
  destination: keyof typeof exportErrors,
) {
  try {
    const now = new Date()
    const document = await loadExport(context, sessionID, now, view)

    if (!document) {
      return
    }

    if (destination === 'clipboard') {
      copyExport(context, document)
    } else {
      await saveExport(context, sessionID, now, document)
    }
  } catch {
    context.ui.toast.show({ variant: 'error', message: exportErrors[destination] })
  }
}

function UsageDialog(props: DialogProps) {
  const { context, store, sessionID, version } = props
  const { theme } = context
  const dimensions = useTerminalDimensions()
  const [width, setWidth] = createSignal(Math.max(1, context.renderer.width - 4))
  const [overflows, setOverflows] = createSignal(false)
  const [config, setConfig] = createSignal<CompactionConfig>()
  const [mode, setMode] = createSignal<ChartMode>('added')
  const [cursor, setCursor] = createSignal<string>()
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())
  let scrollbox:
    | {
        scrollChildIntoView(child: string): void
        scrollTo(position: number): void
        scrollHeight: number
        viewport: { height: number }
      }
    | undefined

  const view = createMemo(() => {
    version()

    return store.dialogView(sessionID)
  })
  const usage = createMemo(() => view()?.usage)
  const rows = createMemo(() => {
    const data = usage()

    return data && buildRows(data)
  })
  const allRows = createMemo(() => rows()?.groups.flatMap((group) => group.rows) ?? [])
  const keys = createMemo(() => allRows().map((row) => row.key))

  createEffect(() => setConfig(props.loadConfig()))

  createEffect(
    on(keys, (next, previous) => setCursor((key) => remapCursor(previous ?? [], next, key))),
  )

  function updateOverflow() {
    if (scrollbox) {
      setOverflows(scrollbox.scrollHeight > scrollbox.viewport.height)
    }
  }

  function moveCursor(delta: number, edge: number) {
    const current = keys()
    const position = current.indexOf(cursor()!)
    const index = Math.max(0, Math.min(position + delta, current.length - 1))
    const key = current[index]

    setCursor(key)

    if (!scrollbox) {
      return
    }

    if (key === undefined || index === position) {
      scrollbox.scrollTo(edge)
    } else {
      scrollbox.scrollChildIntoView(rowID(key))
    }
  }

  function toggleRow() {
    const row = allRows().find(({ key }) => key === cursor())

    if (row?.items.length) {
      const next = new Set(expanded())

      if (!next.delete(row.key)) {
        next.add(row.key)
      }

      setExpanded(next)
    }
  }

  function changeMode(delta: number) {
    setMode((current) => modes[(modes.indexOf(current) + modes.length + delta) % modes.length]!)
  }

  const keyActions = new Map<string, () => void>([
    ['up', () => moveCursor(-1, 0)],
    ['down', () => moveCursor(1, Infinity)],
    ['left', () => changeMode(-1)],
    ['right', () => changeMode(1)],
    ['return', toggleRow],
    ['space', toggleRow],
    ['escape', () => context.ui.dialog.clear()],
    ['r', () => store.retry(sessionID)],
    ['e', () => void exportUsage(context, sessionID, view(), 'file')],
    ['c', () => void exportUsage(context, sessionID, view(), 'clipboard')],
  ])

  const onKeyDown: NonNullable<ScrollBoxProps['onKeyDown']> = (event) => {
    if (!unmodifiedKey(event)) {
      return
    }

    const run = keyActions.get(event.name)

    if (run) {
      event.preventDefault()
      event.stopPropagation()
      run()
    }
  }

  return (
    <box padding={1} paddingLeft={2} paddingRight={2} gap={1}>
      <scrollbox
        ref={(element) => {
          scrollbox = element
        }}
        focused
        maxHeight={Math.max(3, dimensions().height - 10)}
        verticalScrollbarOptions={{ visible: false }}
        contentOptions={{ onSizeChange: updateOverflow }}
        viewportOptions={{ onSizeChange: updateOverflow }}
        onKeyDown={onKeyDown}
      >
        <box
          width="100%"
          gap={1}
          onSizeChange={function () {
            setWidth(Math.max(1, this.width))
          }}
        >
          <Show when={usage()} fallback={<StatusMessage theme={theme} view={view()} />}>
            {(data) => {
              const header = createMemo(() => buildHeader(data(), props.modelLabel(), config()))
              const bar = createMemo(() => buildBar(data(), rows()!, width()))
              const chart = createMemo(() => buildChart(data(), mode(), width()))

              return (
                <>
                  <UsageHeader
                    theme={theme}
                    header={header()}
                    running={context.data.session.status(sessionID) === 'running'}
                    view={view()!}
                  />
                  <Show when={bar()}>{(value) => <StackedBar theme={theme} bar={value()} />}</Show>
                  <Chart theme={theme} chart={chart()} mode={mode()} />
                  <BucketGroups
                    theme={theme}
                    rows={rows()!}
                    cursor={cursor()}
                    expanded={expanded()}
                    width={width()}
                  />
                </>
              )
            }}
          </Show>
        </box>
      </scrollbox>
      <text fg={theme.text.muted}>
        ↑/↓ select · Enter expand · ←/→ chart · r retry · e export · c copy · Esc close
        {overflows() ? ' · PgUp/PgDn scroll' : ''}
      </text>
    </box>
  )
}

export function showUsageDialog(props: DialogProps): () => void {
  const { context, store, sessionID } = props
  const { dialog } = context.ui
  const release = store.watchDialog(sessionID)
  let open = true

  dialog.show(
    () => <UsageDialog {...props} />,
    () => {
      open = false
      release()
    },
  )

  if (open) {
    dialog.set({ size: 'xlarge', centered: true })
  }

  return () => {
    if (open) {
      dialog.clear()
    }
  }
}
