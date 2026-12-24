export interface ModelRef {
  readonly id: string
  readonly providerID: string
}

export interface TriggerFields {
  readonly trigger: number | undefined
  readonly limit: number
  readonly model: ModelRef | undefined
}

interface TokenCounts {
  tokens: number
  inTok?: number
  outTok?: number
}

interface UsageItem extends TokenCounts {
  id: string
  label: string
}

interface UsageBucket extends TokenCounts {
  id: string
  count: number
  items: UsageItem[]
}

interface UsageStep {
  seq: number
  prompt: number
  cacheRead: number
  delta: number
  primary?: string
  label: string
}

interface CacheCounts {
  input: number
  cacheRead: number
  cacheWrite: number
}

export interface ServerUsage {
  throughSeq: number
  window: {
    measured: number
    limit: number
    compactionTrigger?: number
    reserve?: number
    model?: ModelRef
  }
  cache: { last: CacheCounts; session: CacheCounts }
  buckets: UsageBucket[]
  steps: UsageStep[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function isCount(value: unknown): value is number {
  return isInt(value) && value >= 0
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function optional<Key extends string, Value>(
  record: Record<string, unknown>,
  key: Key,
  parse: (value: unknown) => Value | undefined,
): Partial<Record<Key, Value>> | undefined {
  if (!(key in record)) {
    return {}
  }

  const value = parse(record[key])

  return value === undefined ? undefined : ({ [key]: value } as Record<Key, Value>)
}

function count(value: unknown): number | undefined {
  return isCount(value) ? value : undefined
}

function string(value: unknown): string | undefined {
  return isString(value) ? value : undefined
}

function parseModel(value: unknown): ModelRef | undefined {
  if (!isRecord(value) || !isString(value.id) || !isString(value.providerID)) {
    return undefined
  }

  return { id: value.id, providerID: value.providerID }
}

function parseTriggerWindow(value: unknown) {
  if (!isRecord(value) || !isCount(value.limit)) {
    return undefined
  }

  const trigger = optional(value, 'compactionTrigger', count)
  const model = optional(value, 'model', parseModel)

  return trigger && model ? { limit: value.limit, ...trigger, ...model } : undefined
}

export function triggerFields(value: unknown): TriggerFields | undefined {
  const window = isRecord(value) ? parseTriggerWindow(value.window) : undefined

  return window && { limit: window.limit, trigger: window.compactionTrigger, model: window.model }
}

function parseWindow(value: unknown): ServerUsage['window'] | undefined {
  if (!isRecord(value) || !isCount(value.measured)) {
    return undefined
  }

  const window = parseTriggerWindow(value)
  const reserve = optional(value, 'reserve', count)

  return window && reserve ? { ...window, ...reserve, measured: value.measured } : undefined
}

function parseCounts(value: unknown): CacheCounts | undefined {
  if (!isRecord(value)) {
    return undefined
  }

  const { input, cacheRead, cacheWrite } = value

  return isCount(input) && isCount(cacheRead) && isCount(cacheWrite)
    ? { input, cacheRead, cacheWrite }
    : undefined
}

function parseCache(value: unknown): ServerUsage['cache'] | undefined {
  if (!isRecord(value)) {
    return undefined
  }

  const last = parseCounts(value.last)
  const session = parseCounts(value.session)

  return last && session ? { last, session } : undefined
}

function parseArray<Value>(
  input: unknown,
  parse: (value: unknown) => Value | undefined,
): Value[] | undefined {
  if (!Array.isArray(input)) {
    return undefined
  }

  const values: Value[] = []

  for (const raw of input) {
    const value = parse(raw)

    if (value === undefined) {
      return undefined
    }

    values.push(value)
  }

  return values
}

function parseTokens(value: Record<string, unknown>): TokenCounts | undefined {
  if (!isCount(value.tokens)) {
    return undefined
  }

  const input = optional(value, 'inTok', count)
  const output = optional(value, 'outTok', count)

  return input && output ? { tokens: value.tokens, ...input, ...output } : undefined
}

function parseItem(value: unknown): UsageItem | undefined {
  if (!isRecord(value) || !isString(value.id) || !isString(value.label)) {
    return undefined
  }

  const tokens = parseTokens(value)

  return tokens && { id: value.id, label: value.label, ...tokens }
}

function parseBucket(value: unknown): UsageBucket | undefined {
  if (!isRecord(value) || !isString(value.id) || !isCount(value.count)) {
    return undefined
  }

  const tokens = parseTokens(value)
  const items = parseArray(value.items, parseItem)

  return tokens && items ? { id: value.id, count: value.count, items, ...tokens } : undefined
}

function parseStep(value: unknown): UsageStep | undefined {
  if (!isRecord(value)) {
    return undefined
  }

  const { seq, prompt, cacheRead, delta, label } = value

  if (
    !isCount(seq) ||
    !isCount(prompt) ||
    !isCount(cacheRead) ||
    !isInt(delta) ||
    !isString(label)
  ) {
    return undefined
  }

  const primary = optional(value, 'primary', string)

  return primary && { seq, prompt, cacheRead, delta, label, ...primary }
}

function parseBuckets(value: unknown): UsageBucket[] | undefined {
  const buckets = parseArray(value, parseBucket)

  return buckets && new Set(buckets.map((bucket) => bucket.id)).size === buckets.length
    ? buckets
    : undefined
}

export function parseUsage(value: unknown): ServerUsage | null {
  if (!isRecord(value) || !isCount(value.throughSeq)) {
    return null
  }

  const window = parseWindow(value.window)
  const cache = parseCache(value.cache)
  const buckets = parseBuckets(value.buckets)
  const steps = parseArray(value.steps, parseStep)

  return window && cache && buckets && steps
    ? { throughSeq: value.throughSeq, window, cache, buckets, steps }
    : null
}
