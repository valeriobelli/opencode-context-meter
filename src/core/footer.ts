import type { CompactionConfig, CompactionPressure, PressureStatus } from './advice.ts'
import { resolvePressure } from './pressure.ts'

interface PromptTokens {
  readonly input?: number
  readonly cache?: {
    readonly read?: number
    readonly write?: number
  }
}

interface FileAttachmentLike {
  readonly data?: string
  readonly mime?: string
}

interface ToolContentLike {
  readonly type: string
  readonly text?: string
  readonly uri?: string
}

interface AssistantPartLike {
  readonly type: string
  readonly name?: string
  readonly text?: string
  readonly state?: {
    readonly status?: string
    readonly input?: unknown
    readonly content?: readonly ToolContentLike[]
  }
}

interface MessageLike {
  readonly type: string
  readonly name?: string
  readonly text?: string
  readonly skills?: readonly { readonly name?: string; readonly text?: string }[]
  readonly status?: string
  readonly summary?: string
  readonly metadata?: { readonly recent?: unknown }
  readonly files?: readonly FileAttachmentLike[]
  readonly command?: string
  readonly output?: {
    readonly output?: string
  }
  readonly content?: readonly AssistantPartLike[]
}

export interface ModelRefLike {
  readonly providerID: string
  readonly modelID?: string
  readonly id?: string
}

interface ModelInfoLike {
  readonly providerID: string
  readonly id: string
  readonly modelID: string
  readonly limit: { readonly context: number; readonly input?: number }
}

type ViewMessage = MessageLike & {
  readonly tokens?: PromptTokens
  readonly model?: ModelRefLike
  readonly time: { readonly created: number }
}

export function findAssistantUsage<
  T extends { readonly type: string; readonly tokens?: PromptTokens; readonly status?: string },
>(messages: readonly T[]): (T & { readonly type: 'assistant' }) | undefined {
  const boundary = messages.findLastIndex(
    (message) => message.type === 'compaction' && message.status === 'completed',
  )

  return messages
    .slice(boundary + 1)
    .findLast(
      (message): message is T & { readonly type: 'assistant' } =>
        message.type === 'assistant' && message.tokens !== undefined,
    )
}

export function promptTokensFromUsage(tokens: PromptTokens | undefined): number | undefined {
  if (!tokens) {
    return undefined
  }

  const total = (tokens.input ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)

  return Number.isFinite(total) && total >= 0 ? total : undefined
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
  const localLimit =
    limits && (limits.input !== undefined ? Math.min(limits.context, limits.input) : limits.context)

  return {
    contextLimit: limits?.context,
    localLimit,
    limits,
    modelLabel: modelLabelFor(modelRef),
    model: modelRef,
  }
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
    assistantModel: assistant?.model,
  }
}

type LocalUsage = ReturnType<typeof resolveUsage>

interface FooterServerView {
  readonly trigger: number
  readonly limit: number
}

const validTokens = (tokens: number | undefined) =>
  tokens !== undefined && Number.isFinite(tokens) && tokens >= 0 ? Math.round(tokens) : undefined

export function footerState(
  local: LocalUsage,
  config: CompactionConfig | undefined,
  server?: FooterServerView,
) {
  const tokens = validTokens(local.promptTokens)
  const limit = server ? server.limit : local.localLimit
  const contextPercent =
    tokens !== undefined && limit !== undefined && Number.isFinite(limit) && limit > 0
      ? Math.round((tokens / limit) * 100)
      : undefined
  const pressure = resolvePressure({
    tokens,
    trigger: server?.trigger,
    config,
    limits: { context: local.localLimit },
  })

  return { promptTokens: tokens, contextPercent, pressure }
}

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

export const formatTokens = (tokens: number) => {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`
  }

  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`
  }

  return `${tokens}`
}

export function footerLabel(
  state: Pick<ReturnType<typeof footerState>, 'promptTokens' | 'contextPercent'>,
  pressure: CompactionPressure,
): string {
  if (state.promptTokens === undefined) {
    return 'ctx --'
  }

  const amount =
    state.contextPercent !== undefined
      ? `${state.contextPercent}% ${bar(state.contextPercent)}`
      : formatTokens(state.promptTokens)

  return `ctx ${amount} ${pressure.status}`
}
