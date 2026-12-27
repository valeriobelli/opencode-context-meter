import { isDeepStrictEqual } from 'node:util'
import type { ModelRef, TriggerFields } from '../core/usage.ts'

export type StoreEvent =
  | { type: 'session.step.ended'; sessionID: string; model?: ModelRef }
  | { type: 'session.compaction.ended'; sessionID: string }
  | { type: 'session.revert.committed'; sessionID: string }
  | { type: 'session.model.selected'; sessionID: string }
  | { type: 'session.moved'; sessionID: string }
  | { type: 'config.updated' }

interface Scheduler {
  set(callback: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface StoreDeps<Usage> {
  fetch(sessionID: string, topItems: 1 | 20): Promise<unknown>
  subscribe(listener: (event: StoreEvent) => void): () => void
  scheduler: Scheduler
  triggerFields(info: unknown): TriggerFields | undefined
  parse(info: unknown): Usage | null
}

interface DialogView<Usage> {
  readonly state: 'loading' | 'ready' | 'failed' | 'unsupported'
  readonly usage?: Usage
  readonly info?: unknown
  readonly updating: boolean
  readonly lastUpdated?: Date
  readonly refreshFailed: boolean
}

export interface UsageStore<Usage> {
  watchFooter(sessionID: string): () => void
  watchDialog(sessionID: string): () => void
  footerView(
    sessionID: string,
    localModel: ModelRef | undefined,
  ): { trigger: number; limit: number } | undefined
  dialogView(sessionID: string): DialogView<Usage> | undefined
  retry(sessionID: string): void
  subscribe(listener: () => void): () => void
  dispose(): void
}

type FetchResult = { ok: true; info: unknown } | { ok: false }
type FollowUp = 'immediate' | 'debounced'
type Interest = 'footerCount' | 'dialogCount'

interface Entry<Usage> {
  readonly generation: number
  epoch: number
  footerCount: number
  dialogCount: number
  fields?: TriggerFields
  localModel?: ModelRef
  triggerEpoch?: number
  settled: boolean
  lastFetchFailed: boolean
  inFlight: boolean
  followUp?: FollowUp
  timer?: { handle: unknown }
  dialog?: DialogView<Usage>
}

function newEntry<Usage>(generation: number): Entry<Usage> {
  return {
    generation,
    epoch: 0,
    footerCount: 0,
    dialogCount: 0,
    settled: false,
    lastFetchFailed: false,
    inFlight: false,
  }
}

function modelMatches(local: ModelRef | undefined, server: ModelRef | undefined): boolean {
  return local === undefined || (local.id === server?.id && local.providerID === server.providerID)
}

function shouldRefetch(entry: Entry<unknown>, type: StoreEvent['type']): boolean {
  if (type === 'session.step.ended') {
    const needsFooter =
      !entry.settled ||
      entry.lastFetchFailed ||
      !modelMatches(entry.localModel, entry.fields?.model)

    return entry.dialogCount > 0 || (entry.footerCount > 0 && needsFooter)
  }

  if (type === 'session.model.selected' || type === 'config.updated') {
    return entry.footerCount > 0
  }

  return true
}

function hasSameDialogInfo<Usage>(view: DialogView<Usage>, result: FetchResult): boolean {
  return result.ok && view.state === 'ready' && isDeepStrictEqual(view.info, result.info)
}

function dialogAfter<Usage>(
  view: DialogView<Usage>,
  result: FetchResult,
  parse: StoreDeps<Usage>['parse'],
): DialogView<Usage> {
  if (hasSameDialogInfo(view, result)) {
    return { ...view, lastUpdated: new Date(), updating: false, refreshFailed: false }
  }

  const usage = result.ok ? parse(result.info) : null

  if (result.ok && usage !== null) {
    return {
      state: 'ready',
      usage,
      info: result.info,
      lastUpdated: new Date(),
      updating: false,
      refreshFailed: false,
    }
  }

  if (view.state === 'ready' || view.state === 'unsupported') {
    return { ...view, updating: false, refreshFailed: true }
  }

  return result.ok
    ? { state: 'unsupported', info: result.info, updating: false, refreshFailed: false }
    : { state: 'failed', updating: false, refreshFailed: false }
}

export function createUsageStore<Usage>(deps: StoreDeps<Usage>): UsageStore<Usage> {
  const entries = new Map<string, Entry<Usage>>()
  const listeners = new Set<() => void>()
  let generation = 0
  let disposed = false

  function notify() {
    for (const listener of listeners) {
      listener()
    }
  }

  function isCurrent(sessionID: string, entry: Entry<Usage>) {
    return entries.get(sessionID)?.generation === entry.generation
  }

  function clearTimer(entry: Entry<Usage>) {
    const timer = entry.timer

    if (timer) {
      entry.timer = undefined
      deps.scheduler.clear(timer.handle)
    }
  }

  function requestNow(sessionID: string, entry: Entry<Usage>, kind: FollowUp) {
    clearTimer(entry)

    if (entry.inFlight) {
      entry.followUp = kind

      return
    }

    const topItems = entry.dialogCount > 0 ? 20 : 1

    entry.inFlight = true

    if (entry.dialog?.state === 'failed') {
      entry.dialog = { state: 'loading', updating: false, refreshFailed: false }
    } else if (entry.dialog && entry.dialog.state !== 'loading') {
      entry.dialog = { ...entry.dialog, updating: true }
    }

    void runFetch(sessionID, entry, topItems, entry.epoch)
  }

  function applyResult(
    entry: Entry<Usage>,
    topItems: 1 | 20,
    startEpoch: number,
    result: FetchResult,
  ) {
    const fields = result.ok ? deps.triggerFields(result.info) : undefined

    entry.lastFetchFailed = fields === undefined

    if (startEpoch === entry.epoch) {
      entry.fields = fields
      entry.triggerEpoch = startEpoch
      entry.settled = fields?.model !== undefined
    }

    if (topItems === 20 && entry.dialog) {
      entry.dialog = dialogAfter(entry.dialog, result, (info) => deps.parse(info))
    }
  }

  async function runFetch(
    sessionID: string,
    entry: Entry<Usage>,
    topItems: 1 | 20,
    startEpoch: number,
  ) {
    let result: FetchResult

    try {
      result = { ok: true, info: await deps.fetch(sessionID, topItems) }
    } catch {
      result = { ok: false }
    }

    if (!isCurrent(sessionID, entry)) {
      return
    }

    entry.inFlight = false
    applyResult(entry, topItems, startEpoch, result)

    const followUp = entry.followUp

    entry.followUp = undefined

    if (followUp) {
      requestNow(sessionID, entry, followUp)
    }

    notify()
  }

  function debounce(sessionID: string, entry: Entry<Usage>) {
    if (entry.followUp === 'immediate') {
      return
    }

    clearTimer(entry)
    entry.followUp = undefined

    const timer = {
      handle: deps.scheduler.set(() => {
        if (entry.timer === timer) {
          entry.timer = undefined
          requestNow(sessionID, entry, 'debounced')
          notify()
        }
      }, 500),
    }

    entry.timer = timer
  }

  function updateForEvent(sessionID: string, entry: Entry<Usage>, type: StoreEvent['type']) {
    const invalidates = type !== 'session.step.ended'

    if (invalidates) {
      entry.epoch += 1
    }

    if (shouldRefetch(entry, type)) {
      debounce(sessionID, entry)

      return true
    }

    return invalidates
  }

  function onEvent(event: StoreEvent) {
    if (event.type === 'config.updated') {
      if (entries.size > 0) {
        for (const [sessionID, entry] of entries) {
          updateForEvent(sessionID, entry, event.type)
        }

        notify()
      }

      return
    }

    const entry = entries.get(event.sessionID)

    // The footer records its model when it re-renders, which may happen after this event.
    if (entry && event.type === 'session.step.ended' && event.model) {
      entry.localModel = event.model
    }

    if (entry && updateForEvent(event.sessionID, entry, event.type)) {
      notify()
    }
  }

  function releaseInterest(sessionID: string, entry: Entry<Usage>, interest: Interest) {
    entry[interest] -= 1

    if (entry.dialogCount === 0) {
      entry.dialog = undefined
    }

    if (entry.footerCount + entry.dialogCount === 0) {
      entries.delete(sessionID)
      clearTimer(entry)
      entry.followUp = undefined
    }

    notify()
  }

  function watch(sessionID: string, interest: Interest): () => void {
    if (disposed) {
      return () => {}
    }

    const existing = entries.get(sessionID)
    const entry = existing ?? newEntry<Usage>(++generation)

    entries.set(sessionID, entry)
    entry[interest] += 1

    if (interest === 'dialogCount') {
      entry.dialog ??= { state: 'loading', updating: false, refreshFailed: false }
    }

    if (!existing || interest === 'dialogCount') {
      requestNow(sessionID, entry, 'immediate')
    }

    notify()
    let released = false

    return () => {
      if (!released && isCurrent(sessionID, entry)) {
        released = true
        releaseInterest(sessionID, entry, interest)
      }
    }
  }

  function footerView(sessionID: string, localModel: ModelRef | undefined) {
    const entry = entries.get(sessionID)

    if (!entry) {
      return undefined
    }

    entry.localModel = localModel
    const { fields } = entry
    const trigger = fields?.trigger

    if (!fields || trigger === undefined || !Number.isFinite(trigger) || trigger <= 0) {
      return undefined
    }

    return entry.triggerEpoch === entry.epoch && modelMatches(localModel, fields.model)
      ? { trigger, limit: fields.limit }
      : undefined
  }

  const stopEvents = deps.subscribe(onEvent)

  return {
    watchFooter: (sessionID) => watch(sessionID, 'footerCount'),
    watchDialog: (sessionID) => watch(sessionID, 'dialogCount'),
    footerView,
    dialogView: (sessionID) => entries.get(sessionID)?.dialog,
    retry(sessionID) {
      const entry = entries.get(sessionID)

      if (entry && entry.followUp !== 'immediate') {
        requestNow(sessionID, entry, 'immediate')
        notify()
      }
    },
    subscribe(listener) {
      if (disposed) {
        return () => {}
      }

      listeners.add(listener)

      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      if (disposed) {
        return
      }

      disposed = true
      listeners.clear()

      for (const entry of entries.values()) {
        clearTimer(entry)
        entry.followUp = undefined
      }

      entries.clear()
      stopEvents()
    },
  }
}
