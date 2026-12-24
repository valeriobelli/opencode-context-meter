export interface ModelRef {
  readonly id: string
  readonly providerID: string
}

export interface TriggerFields {
  readonly trigger: number | undefined
  readonly limit: number
  readonly model: ModelRef | undefined
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isModelRef(value: unknown): value is ModelRef {
  return (
    isObject(value) &&
    'id' in value &&
    typeof value.id === 'string' &&
    'providerID' in value &&
    typeof value.providerID === 'string'
  )
}

export function triggerFields(value: unknown): TriggerFields | undefined {
  if (!isObject(value) || !('window' in value) || !isObject(value.window)) {
    return undefined
  }

  const { window } = value

  if (!('limit' in window) || !isNonNegativeInteger(window.limit)) {
    return undefined
  }

  const trigger = 'compactionTrigger' in window ? window.compactionTrigger : undefined
  const model = 'model' in window ? window.model : undefined

  if (
    !isNonNegativeInteger(trigger) &&
    !(trigger === undefined && !('compactionTrigger' in window))
  ) {
    return undefined
  }

  if (!isModelRef(model) && !(model === undefined && !('model' in window))) {
    return undefined
  }

  return { limit: window.limit, trigger, model }
}
