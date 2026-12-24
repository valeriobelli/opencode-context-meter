export function stripText(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripText)
  }

  if (value === null || typeof value !== 'object') {
    return value
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'text')
      .map(([key, child]) => [key, stripText(child)]),
  )
}

export function exportDocument({
  now,
  usage,
  raw,
  rawError,
  unrecognised,
}: {
  now: Date
  usage: unknown
  raw?: unknown
  rawError?: string
  unrecognised?: boolean
}): Record<string, unknown> {
  const document: Record<string, unknown> = {
    exportedAt: now.toISOString(),
    usage: stripText(usage),
  }

  if (rawError !== undefined) {
    document.rawError = rawError
  } else if (raw !== undefined) {
    document.raw = stripText(raw)
  }

  if (unrecognised) {
    document.unrecognised = true
  }

  return document
}

export function exportFileName(sessionID: string, now: Date, retry: boolean): string {
  const safeID = sessionID.replace(/[^A-Za-z0-9_-]/g, '_')
  const stamp = now.toISOString().replace(/[-:.]/g, '')

  return `opencode-context-${safeID}-${stamp}${retry ? '-1' : ''}.json`
}

export function canCopy(json: string): boolean {
  return new TextEncoder().encode(json).byteLength <= 100_000
}
