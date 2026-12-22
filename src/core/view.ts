import {
  compactionBenefit,
  compactionPressure,
  effectiveCompactionConfig,
  type CompactionConfig,
  type CompactionPressure,
  type PressureStatus,
} from './advice.ts'
import {
  contextComposition,
  estimateComposition,
  findAssistantUsage,
  promptMessages,
  promptTokensFromUsage,
  reportCategoryTabs,
  type CompositionEstimate,
  type Contributor,
  type MessageLike,
  type PromptTokens,
} from './estimate.ts'
import { categoryRows, formatTokens } from './report.ts'
import { loadVerifiedSnapshot } from './snapshot.ts'
import type { RequestSnapshot } from './request.ts'

// UI-agnostic report logic shared by the TUI (./tui) and the desktop GUI (./gui-experimental).

export interface ModelRefLike {
  readonly providerID: string
  readonly modelID?: string
  readonly id?: string
}

export interface ModelInfoLike {
  readonly providerID: string
  readonly id: string
  readonly modelID: string
  readonly limit: { readonly context: number; readonly input?: number }
}

export type ViewMessage = MessageLike & {
  readonly tokens?: PromptTokens
  readonly model?: ModelRefLike
  readonly time: { readonly created: number }
}

export const DIALOG_TITLE = 'Context composition (estimated)'
export const REPORT_TABS = ['Overview', 'Skills', 'Tools', 'System'] as const

export type ReportTab = (typeof REPORT_TABS)[number]

export type ReportPage = {
  summary?: string
  categories: ReturnType<typeof categoryRows>
  notes: string[]
}

export type ReportPages = Record<ReportTab, ReportPage>

export const pressureFeedback = {
  low: 'success',
  warning: 'warning',
  urgent: 'error',
  unknown: undefined,
  disabled: undefined,
} as const satisfies Record<PressureStatus, 'success' | 'warning' | 'error' | undefined>

const bar = (percent: number) => {
  const filled = Math.max(0, Math.min(8, Math.round((percent / 100) * 8)))

  return `${'▰'.repeat(filled)}${'▱'.repeat(8 - filled)}`
}

function modelLabelFor(modelRef: ModelRefLike | undefined): string | undefined {
  if (!modelRef) {
    return undefined
  }

  const modelID = modelRef.modelID ?? modelRef.id

  if (!modelID) {
    return modelRef.providerID
  }

  return modelID.startsWith(`${modelRef.providerID}/`)
    ? modelID
    : `${modelRef.providerID}/${modelID}`
}

function matchesModelRef(item: ModelInfoLike, modelRef: ModelRefLike): boolean {
  const targetID = modelRef.modelID ?? modelRef.id

  if (!targetID || item.providerID !== modelRef.providerID) {
    return false
  }

  return item.id === targetID || item.modelID === targetID
}

function describeModel(
  models: readonly ModelInfoLike[] | undefined,
  modelRef: ModelRefLike | undefined,
) {
  const limits = modelRef
    ? models?.find((item) => matchesModelRef(item, modelRef))?.limit
    : undefined

  return { contextLimit: limits?.context, limits, modelLabel: modelLabelFor(modelRef) }
}

/**
 * Usage of the latest assistant step and the limits of its model. `fallbackModel` is used before
 * any assistant has reported usage (the client's selected model, else the session's model).
 */
export function resolveUsage(
  messages: readonly ViewMessage[],
  models: readonly ModelInfoLike[] | undefined,
  fallbackModel: ModelRefLike | undefined,
) {
  const assistant = findAssistantUsage(messages)

  return {
    promptTokens: promptTokensFromUsage(assistant?.tokens),
    ...describeModel(models, assistant?.model ?? fallbackModel),
  }
}

export type Usage = ReturnType<typeof resolveUsage>

/** Last-step usage as the app's session list reports it (OpenCode Desktop's `Session`). */
export interface SessionUsageLike {
  readonly usage?: {
    readonly input: number
    readonly cacheRead: number
    readonly cacheWrite: number
  }
  readonly usageProviderId?: string
  readonly usageModelId?: string
  readonly usageCreated?: number
}

/** The model shown before any usage: the composer's choice when given, else the session's own. */
export function fallbackModelRef(
  composer: { readonly providerId: string; readonly modelId: string } | null | undefined,
  session: { readonly providerId?: string; readonly modelId?: string },
): ModelRefLike | undefined {
  if (composer) {
    return { providerID: composer.providerId, modelID: composer.modelId }
  }

  return session.providerId
    ? { providerID: session.providerId, modelID: session.modelId }
    : undefined
}

/** The session's last reported step as the single message `resolveUsage` reads. */
export function sessionUsageMessages(session: SessionUsageLike): ViewMessage[] {
  const { usage, usageProviderId } = session

  if (!usage || !usageProviderId) {
    return []
  }

  return [
    {
      type: 'assistant',
      tokens: { input: usage.input, cache: { read: usage.cacheRead, write: usage.cacheWrite } },
      model: { providerID: usageProviderId, modelID: session.usageModelId },
      time: { created: session.usageCreated ?? 0 },
    },
  ]
}

function windowLine(
  report: CompositionEstimate,
  modelLabel: string | undefined,
  contextLimit: number | undefined,
): string {
  const name = modelLabel ?? 'Current model'

  if (
    report.contextPercent === undefined ||
    contextLimit === undefined ||
    report.totalTokens === undefined
  ) {
    return `${name} · ${formatTokens(report.totalTokens ?? 0)} prompt tokens (model limit unavailable)`
  }

  return `${name} · ${formatTokens(report.totalTokens)} / ${formatTokens(contextLimit)} (${report.contextPercent}%)`
}

function pressureLines(pressure: CompactionPressure): string[] {
  const threshold =
    pressure.status === 'disabled'
      ? 'disabled'
      : pressure.threshold === undefined
        ? 'unknown'
        : `~${formatTokens(pressure.threshold)} tokens`

  return [
    `Compaction pressure: ${pressure.status}${'percent' in pressure ? ` (~${Math.round(pressure.percent)}% of threshold)` : ''}`,
    `Estimated auto-compaction threshold: ${threshold}`,
  ]
}

function formatReport(
  report: CompositionEstimate,
  modelLabel: string | undefined,
  contextLimit: number | undefined,
  pressure: CompactionPressure,
  fresh: boolean,
  contributors: readonly Contributor[],
  categoryChars: Readonly<Record<string, number>>,
): ReportPages {
  if (report.totalTokens === undefined) {
    const empty = {
      summary:
        'No prompt token usage is available yet for this session. Send a prompt or wait for a response, then run /context again.',
      categories: [],
      notes: [],
    }

    return { Overview: empty, Skills: empty, Tools: empty, System: empty }
  }

  const category = (name: string) => report.categories.find((item) => item.name === name)?.tokens
  const benefit = compactionBenefit({
    promptTokens: report.totalTokens,
    systemTokens: category('System & instructions'),
    definitionTokens: category('MCP & tool definitions'),
    conversationTokens: category('Conversation'),
    toolTokens: category('Tool outputs & files'),
    fresh,
    pressure: pressure.status,
  })

  const notes = [
    'Category sizes are character/4 estimates, scaled to reported prompt tokens. Actual compaction may differ and does not guarantee savings.',
    ...(fresh
      ? []
      : [
          'Server snapshot unavailable or stale: hidden skill catalogs, tool definitions and system instructions remain unattributed.',
        ]),
  ]
  const detail = (tab: ReportTab) => ({
    categories: categoryRows(
      report.categories.filter((category) => reportCategoryTabs(category.name).includes(tab)),
      contributors,
      categoryChars,
    ),
    notes,
  })

  return {
    Overview: {
      summary: [
        windowLine(report, modelLabel, contextLimit),
        ...pressureLines(pressure),
        `Potential benefit: ${benefit.kind}`,
        benefit.reason,
        ...(benefit.suggestion ? [benefit.suggestion] : []),
      ].join('\n'),
      categories: categoryRows(report.categories, [], categoryChars),
      notes,
    },
    Skills: detail('Skills'),
    Tools: detail('Tools'),
    System: detail('System'),
  }
}

const escapeCell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ')

/** Renders one report tab as Markdown, for clients with a Markdown renderer (the desktop GUI). */
export function pageMarkdown(page: ReportPage): string {
  const blocks: string[] = []

  if (page.summary) {
    blocks.push(page.summary.split('\n').join('  \n'))
  }

  for (const category of page.categories) {
    const rows = category.items.map((item) => `| ${escapeCell(item.name)} | ${item.value} |`)

    blocks.push(
      rows.length > 0
        ? [
            `**${category.name}** · ${category.value}`,
            '',
            '| Contributor | Tokens |',
            '| --- | ---: |',
            ...rows,
          ].join('\n')
        : `**${category.name}** · ${category.value}`,
    )
  }

  for (const note of page.notes) {
    blocks.push(`_${note}_`)
  }

  return blocks.join('\n\n')
}

/** Compact meter state for a footer or pill. */
export function meter(usage: Usage, config: CompactionConfig | undefined) {
  const report = estimateComposition({
    promptTokens: usage.promptTokens,
    contextLimit: usage.contextLimit,
    conversationChars: 0,
    toolChars: 0,
  })
  const pressure = compactionPressure({
    config,
    limits: usage.limits,
    promptTokens: usage.promptTokens,
  })

  return { report, pressure }
}

export function footerLabel(report: CompositionEstimate, pressure: CompactionPressure): string {
  if (report.totalTokens === undefined) {
    return 'ctx --'
  }

  const amount =
    report.contextPercent !== undefined
      ? `${report.contextPercent}% ${bar(report.contextPercent)}`
      : formatTokens(report.totalTokens)

  return `ctx ${amount} ${pressure.status}`
}

export interface ReportSource<M extends ViewMessage> {
  /** Raw `session.context` read: the active context, also used to detect changes while loading. */
  readServerMessages(): Promise<unknown>
  /** The client's cached messages, used when the server read fails. Without it, that failure fails the report. */
  cachedMessages?(): readonly M[]
  models(): readonly ModelInfoLike[] | undefined
  fallbackModel(): ModelRefLike | undefined
  readConfig(): Promise<readonly Parameters<typeof effectiveCompactionConfig>[0][number][]>
  readSnapshot(): Promise<RequestSnapshot | null>
  status(): 'idle' | 'running'
}

async function readActiveMessages<M extends ViewMessage>(
  source: ReportSource<M>,
): Promise<readonly M[]> {
  try {
    const res = await source.readServerMessages()

    return Array.isArray(res) ? (res as M[]) : []
  } catch (error) {
    if (!source.cachedMessages) {
      throw error
    }

    return source.cachedMessages()
  }
}

/** Loads the full report. Returns `null` when the session changed while loading. */
export async function loadReport<M extends ViewMessage>(
  source: ReportSource<M>,
): Promise<ReportPages | null> {
  const messages = await readActiveMessages(source)
  const usage = resolveUsage(messages, source.models(), source.fallbackModel())
  const [config, snapshot] = await Promise.all([
    source
      .readConfig()
      .then(effectiveCompactionConfig)
      .catch(() => undefined),
    loadVerifiedSnapshot(
      messages,
      () => source.readSnapshot(),
      () => source.readServerMessages(),
      () => source.status(),
    ).catch(() => null),
  ])

  if (snapshot === null) {
    return null
  }

  const pressure = compactionPressure({
    config,
    limits: usage.limits,
    promptTokens: usage.promptTokens,
  })
  const { report, contributors, categoryChars } = contextComposition(
    promptMessages(messages),
    usage,
    snapshot,
  )

  return formatReport(
    report,
    usage.modelLabel,
    usage.contextLimit,
    pressure,
    snapshot !== undefined,
    contributors,
    categoryChars,
  )
}

export interface ReportRequest {
  readonly sessionKey: string
  /** The latest assistant step that reported usage. */
  readonly step: string
  readonly refresh: number
}

/**
 * Decides whether a report panel reloads. Returns `previous` (the same object) to keep the current
 * request: while nothing changed, and while the same session runs, because its context keeps
 * changing and the snapshot cannot be verified until the run ends. A refresh always reloads.
 */
export function nextReportRequest<R extends ReportRequest>(
  previous: R | undefined,
  next: R,
  running: boolean,
): R {
  if (!previous || previous.sessionKey !== next.sessionKey || previous.refresh !== next.refresh) {
    return next
  }

  return running || previous.step === next.step ? previous : next
}

/**
 * Decides whether a reload starts a load: on a changed request, and when no report exists yet and
 * none is loading or has failed. Session events during the first load don't restart it, and after
 * a failure only a changed request (a new step, or Refresh) retries, so the failure stays visible
 * and a failing server isn't asked again on every session event.
 */
export function shouldStartReportLoad(
  state: { latest?: unknown; loading: boolean; failed: boolean },
  previous: ReportRequest | undefined,
  next: ReportRequest,
): boolean {
  return next !== previous || (!state.latest && !state.loading && !state.failed)
}

export interface LoadedReport {
  readonly sessionKey: string
  /** `null` when the session changed while loading and there is no earlier report to keep. */
  readonly pages: ReportPages | null
  /** The session changed while loading, so this is the previous complete report. */
  readonly stale: boolean
}

/** Keeps the session's previous complete report when a reload could not be verified. */
export function settleReport(
  previous: LoadedReport | undefined,
  sessionKey: string,
  pages: ReportPages | null,
): LoadedReport {
  if (pages === null && previous?.sessionKey === sessionKey && previous.pages) {
    return { ...previous, stale: true }
  }

  return { sessionKey, pages, stale: false }
}

type PanelNotice = 'failed' | 'changed' | 'stale'

/** What the desktop report panel shows: notices, a loader before the first result, and the pages. */
export function reportPanel(latest: LoadedReport | undefined, failed: boolean, loading: boolean) {
  const showFailure = failed && !loading
  const notices: PanelNotice[] = showFailure ? ['failed'] : []

  if (latest?.pages === null) {
    notices.push('changed')
  }

  if (latest?.stale) {
    notices.push('stale')
  }

  return { notices, loader: !latest && !showFailure, pages: latest?.pages ?? undefined }
}
