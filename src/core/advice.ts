export type PressureStatus = 'low' | 'warning' | 'urgent' | 'disabled' | 'unknown'

export interface CompactionConfig {
  readonly auto?: boolean
  readonly buffer?: number | string
}

export function effectiveCompactionConfig(
  entries: readonly {
    readonly type: string
    readonly info?: { readonly compaction?: CompactionConfig }
  }[],
): CompactionConfig {
  const config: { auto?: boolean; buffer?: number | string } = {}

  for (const entry of entries) {
    if (entry.type === 'document') {
      Object.assign(config, entry.info?.compaction)
    }
  }

  return config
}

export interface ModelLimits {
  readonly context?: number
  readonly input?: number
}

export type CompactionPressure =
  | { readonly status: 'disabled'; readonly threshold?: never }
  | { readonly status: 'unknown'; readonly threshold?: number }
  | {
      readonly status: 'low' | 'warning' | 'urgent'
      readonly threshold: number
      readonly percent: number
    }

const validCount = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value >= 0

/**
 * The model's usable window. A limit of 0 means unknown, so this is the smaller positive limit,
 * else the only positive one, else undefined. Any invalid limit makes the window unknown.
 */
export function usableWindow({ context = 0, input = 0 }: ModelLimits): number | undefined {
  if (!validCount(context) || !validCount(input)) {
    return undefined
  }

  return (context && input ? Math.min(context, input) : context || input) || undefined
}

const validTrigger = (value: number | undefined): value is number =>
  value !== undefined && Number.isFinite(value) && value > 0

function pressureFor(promptTokens: number | undefined, threshold: number): CompactionPressure {
  if (!validCount(promptTokens)) {
    return { status: 'unknown', threshold }
  }

  const percent = (promptTokens / threshold) * 100

  return {
    status: percent >= 95 ? 'urgent' : percent >= 80 ? 'warning' : 'low',
    threshold,
    percent,
  }
}

function compactionThreshold(
  window: number,
  buffer: CompactionConfig['buffer'],
): number | undefined {
  if (
    buffer !== undefined &&
    !(typeof buffer === 'number'
      ? Number.isSafeInteger(buffer) && buffer >= 0
      : /^([1-9]\d?(\.\d+)?)%$/u.test(buffer))
  ) {
    return undefined
  }

  // shortcut: mirrors OpenCode v2.4.1's ceiling; revisit when its compaction semantics change.
  const tokens =
    typeof buffer === 'string' ? Math.round((window * Number.parseFloat(buffer)) / 100) : buffer
  const reserve =
    tokens !== undefined && tokens < window
      ? tokens
      : Math.max(Math.floor(window * 0.15), window >= 32_000 ? 16_000 : 0)

  return window - reserve
}

export function compactionPressure({
  config,
  limits,
  promptTokens,
  threshold,
}: {
  readonly config: CompactionConfig | undefined
  readonly limits: ModelLimits | undefined
  readonly promptTokens: number | undefined
  readonly threshold?: number
}): CompactionPressure {
  if (config?.auto === false) {
    return { status: 'disabled' }
  }

  if (validTrigger(threshold)) {
    return pressureFor(promptTokens, threshold)
  }

  if (!config || (config.auto !== undefined && config.auto !== true) || !limits) {
    return { status: 'unknown' }
  }

  const window = usableWindow(limits)

  if (!window) {
    return { status: 'unknown' }
  }

  const localThreshold = compactionThreshold(window, config.buffer)

  if (localThreshold === undefined) {
    return { status: 'unknown' }
  }

  return pressureFor(promptTokens, localThreshold)
}
