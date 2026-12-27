import assert from 'node:assert/strict'
import { test } from 'node:test'
import { triggerFields } from '../src/core/usage.ts'
import { createUsageStore, type StoreEvent, type StoreDeps } from '../src/tui/usage-store.ts'

const model = { id: 'claude-x', providerID: 'anthropic' }
const otherModel = { id: 'claude-y', providerID: 'anthropic' }
const expected = { trigger: 100_000, limit: 120_000 }
const info = {
  window: { limit: expected.limit, compactionTrigger: expected.trigger, model },
  label: 'first result',
}

function harness() {
  const requests: { sessionID: string; topItems: number }[] = []
  const responses: ReturnType<typeof Promise.withResolvers<unknown>>[] = []
  const parsed: unknown[] = []
  const timers = new Map<number, { at: number; callback: () => void }>()
  let timerID = 0
  let now = 0
  let listener: ((event: StoreEvent) => void) | undefined
  let subscriptions = 0
  let unsubscriptions = 0

  const deps: StoreDeps<string> = {
    fetch(sessionID, topItems) {
      const response = Promise.withResolvers<unknown>()

      requests.push({ sessionID, topItems })
      responses.push(response)

      return response.promise
    },
    subscribe(next) {
      subscriptions += 1
      listener = next

      return () => {
        listener = undefined
        unsubscriptions += 1
      }
    },
    scheduler: {
      set(callback, ms) {
        const id = ++timerID

        timers.set(id, { at: now + ms, callback })

        return id
      },
      clear(handle) {
        timers.delete(handle as number)
      },
    },
    triggerFields,
    parse(value) {
      parsed.push(value)

      return value &&
        typeof value === 'object' &&
        'label' in value &&
        typeof value.label === 'string'
        ? value.label
        : null
    },
  }
  const store = createUsageStore(deps)

  return {
    store,
    requests,
    parsed,
    timers,
    counts: () => ({ subscriptions, unsubscriptions }),
    emit: (event: StoreEvent) => listener?.(event),
    tick: (ms: number) => {
      now += ms

      for (const [id, { at, callback }] of timers) {
        if (at <= now) {
          timers.delete(id)
          callback()
        }
      }
    },
    resolve: async (index: number, value: unknown = info) => {
      responses[index]!.resolve(value)
      await Promise.resolve()
      await Promise.resolve()
    },
    reject: async (index: number) => {
      responses[index]!.reject(new Error('request failed'))
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

await test('debounces a burst of relevant events for 500 ms after the last one', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchDialog('A')
  await resolve(0)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(400)
  emit({ type: 'session.compaction.ended', sessionID: 'A' })
  tick(499)
  assert.equal(requests.length, 1)
  tick(1)
  assert.equal(requests.length, 2)
})

await test('an immediate retry cancels a pending debounce timer', async () => {
  const { store, emit, tick, resolve, requests, timers } = harness()

  store.watchDialog('A')
  await resolve(0)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  assert.equal(timers.size, 1)
  store.retry('A')
  assert.equal(requests.length, 2)
  assert.equal(timers.size, 0)
  tick(500)
  await resolve(1)
  assert.equal(requests.length, 2)
})

await test('coalesces overlapping event, retry and dialog requests into one follow-up', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  emit({ type: 'session.revert.committed', sessionID: 'A' })
  tick(500)
  store.retry('A')
  store.watchDialog('A')
  store.retry('A')
  assert.deepEqual(requests, [{ sessionID: 'A', topItems: 1 }])

  await resolve(0)

  assert.deepEqual(requests, [
    { sessionID: 'A', topItems: 1 },
    { sessionID: 'A', topItems: 20 },
  ])

  await resolve(1)
  tick(500)
  assert.equal(requests.length, 2)
})

await test('events during a request still wait for the trailing debounce', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchDialog('A')
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  await resolve(0)
  tick(499)
  assert.equal(requests.length, 1)
  tick(1)
  assert.equal(requests.length, 2)
})

await test('deleting the entry clears its timer and queued follow-up', async () => {
  const { store, emit, tick, resolve, requests, timers } = harness()
  const releaseA = store.watchFooter('A')
  const releaseB = store.watchFooter('B')

  store.retry('A')
  emit({ type: 'session.revert.committed', sessionID: 'B' })
  assert.equal(timers.size, 1)
  releaseA()
  releaseB()
  assert.equal(timers.size, 0)
  tick(500)
  await resolve(0)
  await resolve(1)
  assert.equal(requests.length, 2)
})

await test('a dialog opened during a footer request only parses the topItems: 20 follow-up', async () => {
  const { store, resolve, requests, parsed } = harness()

  store.watchFooter('A')
  store.watchDialog('A')
  assert.equal(store.dialogView('A')?.state, 'loading')
  await resolve(0)
  assert.deepEqual(store.footerView('A', model), expected)
  assert.equal(requests[1]?.topItems, 20)
  assert.equal(store.dialogView('A')?.state, 'loading')
  assert.deepEqual(parsed, [])

  await resolve(1)
  assert.equal(store.dialogView('A')?.state, 'ready')
  assert.equal(store.dialogView('A')?.usage, info.label)
  assert.equal(store.dialogView('A')?.info, info)
  assert.deepEqual(parsed, [info])
})

await test('tracks both kinds of interest and releases each watch only once', async () => {
  const { store, requests, resolve } = harness()
  const releaseFirst = store.watchFooter('A')
  const releaseSecond = store.watchFooter('A')
  const releaseDialog = store.watchDialog('A')

  releaseFirst()
  releaseFirst()
  assert.equal(store.dialogView('A')?.state, 'loading')
  await resolve(0)
  await resolve(1)
  releaseDialog()
  releaseDialog()
  assert.equal(store.dialogView('A'), undefined)
  assert.deepEqual(store.footerView('A', model), expected)

  store.retry('A')
  assert.equal(requests[2]?.topItems, 1)
  releaseSecond()
  assert.equal(store.footerView('A', model), undefined)
  await resolve(2)
})

await test('keeps the entry while a dialog remains after the last footer closes', async () => {
  const { store, emit, tick, requests, resolve } = harness()
  const releaseDialog = store.watchDialog('A')
  const releaseFooter = store.watchFooter('A')

  releaseFooter()
  assert.equal(requests.length, 1)
  await resolve(0)
  assert.equal(store.dialogView('A')?.state, 'ready')
  emit({ type: 'session.model.selected', sessionID: 'A' })
  emit({ type: 'config.updated' })
  tick(500)
  assert.equal(requests.length, 1)
  emit({ type: 'session.revert.committed', sessionID: 'A' })
  tick(500)
  assert.equal(requests[1]?.topItems, 20)

  releaseDialog()
  assert.equal(store.dialogView('A'), undefined)
})

await test('drops the old completion and follow-up when watches switch from A to B to A', async () => {
  const { store, requests, resolve } = harness()
  const releaseFirstA = store.watchFooter('A')

  store.retry('A')
  releaseFirstA()
  const releaseB = store.watchFooter('B')

  releaseB()
  store.watchFooter('A')
  let notifications = 0

  store.subscribe(() => {
    notifications += 1
  })

  await resolve(0)
  await resolve(1)
  assert.equal(notifications, 0)
  assert.equal(store.footerView('A', model), undefined)

  assert.deepEqual(
    requests.map(({ sessionID }) => sessionID),
    ['A', 'B', 'A'],
  )

  await resolve(2)
  assert.deepEqual(store.footerView('A', model), expected)
})

await test('events and retries for unwatched sessions do nothing', () => {
  const { store, emit, tick, timers, requests } = harness()

  store.watchFooter('A')
  emit({ type: 'session.step.ended', sessionID: 'B' })
  emit({ type: 'session.model.selected', sessionID: 'B' })
  store.retry('B')
  assert.equal(timers.size, 0)
  tick(500)
  assert.equal(requests.length, 1)
})

await test('a request started before invalidation cannot freshen the trigger', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  emit({ type: 'session.compaction.ended', sessionID: 'A' })
  tick(500)
  await resolve(0)
  assert.equal(store.footerView('A', model), undefined)
  assert.equal(requests.length, 2)

  await resolve(1)
  assert.deepEqual(store.footerView('A', model), expected)
})

await test('revert and model selection invalidate only their session; config invalidates all', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  store.watchFooter('B')
  await resolve(0)
  await resolve(1)
  emit({ type: 'session.revert.committed', sessionID: 'A' })
  assert.equal(store.footerView('A', model), undefined)
  assert.deepEqual(store.footerView('B', model), expected)
  emit({ type: 'session.model.selected', sessionID: 'B' })
  assert.equal(store.footerView('B', model), undefined)
  tick(500)
  await resolve(2)
  await resolve(3)
  emit({ type: 'config.updated' })
  assert.equal(store.footerView('A', model), undefined)
  assert.equal(store.footerView('B', model), undefined)
  tick(500)
  assert.equal(requests.length, 6)
})

async function footerSettledOnModel() {
  const setup = harness()

  setup.store.watchFooter('A')
  await setup.resolve(0)
  assert.deepEqual(setup.store.footerView('A', model), expected)

  return setup
}

await test('a model mismatch hides the trigger and re-enables step refetches', async () => {
  const { store, emit, tick, resolve, requests } = await footerSettledOnModel()

  assert.equal(store.footerView('A', otherModel), undefined)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  assert.equal(requests.length, 2)

  await resolve(1, { window: { ...info.window, model: otherModel } })
  assert.deepEqual(store.footerView('A', otherModel), expected)
})

await test('a step ending on a new model refetches before the footer re-renders', async () => {
  const { emit, tick, requests } = await footerSettledOnModel()

  emit({ type: 'session.step.ended', sessionID: 'A', model: otherModel })
  tick(500)
  assert.equal(requests.length, 2)
})

await test('a step ending on the settled model does not refetch', async () => {
  const { emit, tick, requests } = await footerSettledOnModel()

  emit({ type: 'session.step.ended', sessionID: 'A', model })
  tick(500)
  assert.equal(requests.length, 1)
})

await test('a move hides the trigger at once and only a fetch started after it sets the new one', async () => {
  const { store, emit, tick, resolve, requests } = await footerSettledOnModel()

  store.retry('A')
  emit({ type: 'session.moved', sessionID: 'A' })
  assert.equal(store.footerView('A', model), undefined)
  tick(500)
  await resolve(1)
  assert.equal(store.footerView('A', model), undefined)
  assert.equal(requests.length, 3)

  await resolve(2, { window: { limit: 120_000, compactionTrigger: 90_000, model } })
  assert.deepEqual(store.footerView('A', model), { trigger: 90_000, limit: 120_000 })
})

await test('a settled model with a trigger matches before any local model is remembered', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  await resolve(0)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  assert.equal(requests.length, 1)
  assert.deepEqual(store.footerView('A', undefined), expected)
})

await test('a settled matching model stops step refetches even without a usable trigger', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  await resolve(0, { window: { model, limit: 0 } })
  assert.equal(store.footerView('A', model), undefined)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  assert.equal(requests.length, 1)
})

await test('a result without a model is unsettled even when it has a trigger', async () => {
  const { store, emit, tick, resolve, requests } = harness()

  store.watchFooter('A')
  await resolve(0, { window: { limit: expected.limit, compactionTrigger: expected.trigger } })
  assert.deepEqual(store.footerView('A', undefined), expected)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  assert.equal(requests.length, 2)
})

await test('failed and unrecognised fetches hide the trigger and retry on subsequent steps', async () => {
  const { store, emit, tick, resolve, reject, requests } = harness()

  store.watchFooter('A')
  await resolve(0)
  store.retry('A')
  await reject(1)
  assert.equal(store.footerView('A', model), undefined)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  await resolve(2, { unknown: true })
  assert.equal(store.footerView('A', model), undefined)
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  assert.equal(requests.length, 4)
  await resolve(3)
  assert.deepEqual(store.footerView('A', model), expected)
})

await test('dialog first-load failures can retry, and unsupported data is available for export', async () => {
  const { store, reject, resolve } = harness()
  const unsupported = { window: info.window }

  store.watchDialog('A')
  await reject(0)

  assert.deepEqual(store.dialogView('A'), {
    state: 'failed',
    updating: false,
    refreshFailed: false,
  })

  store.retry('A')
  await resolve(1, unsupported)

  assert.deepEqual(store.dialogView('A'), {
    state: 'unsupported',
    info: unsupported,
    updating: false,
    refreshFailed: false,
  })
})

await test('keeps the last good dialog data and timestamp through refresh failures', async () => {
  const { store, emit, tick, reject, resolve } = harness()

  store.watchDialog('A')
  await resolve(0)
  const ready = store.dialogView('A')

  assert.ok(ready?.lastUpdated instanceof Date)
  store.retry('A')
  assert.deepEqual(store.dialogView('A'), { ...ready, updating: true })
  await reject(1)
  assert.deepEqual(store.dialogView('A'), { ...ready, refreshFailed: true })
  emit({ type: 'session.step.ended', sessionID: 'A' })
  tick(500)
  await resolve(2, { window: info.window })
  assert.deepEqual(store.dialogView('A'), { ...ready, refreshFailed: true })

  const next = { ...info, label: 'updated result' }

  store.retry('A')
  await resolve(3, next)
  assert.equal(store.dialogView('A')?.usage, next.label)
  assert.equal(store.dialogView('A')?.info, next)
  assert.equal(store.dialogView('A')?.refreshFailed, false)
})

await test('an equal refresh keeps the current data and updates the refresh metadata', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 })
  const { store, parsed, resolve, reject } = harness()

  store.watchDialog('A')
  await resolve(0)
  const ready = store.dialogView('A')!

  store.retry('A')
  await reject(1)
  assert.equal(store.dialogView('A')?.refreshFailed, true)

  const next = structuredClone(info)

  t.mock.timers.setTime(1000)
  store.retry('A')
  assert.equal(store.dialogView('A')?.updating, true)
  await resolve(2, next)

  const refreshed = store.dialogView('A')!

  assert.equal(refreshed.info, ready.info)
  assert.equal(refreshed.usage, ready.usage)
  assert.deepEqual(parsed, [info])
  assert.equal(refreshed.lastUpdated?.getTime(), 1000)
  assert.equal(refreshed.updating, false)
  assert.equal(refreshed.refreshFailed, false)
})

await test('a retry or another dialog watch returns a first-load failure to loading', async () => {
  const { store, reject, resolve } = harness()

  store.watchDialog('A')
  await reject(0)
  store.retry('A')

  assert.deepEqual(store.dialogView('A'), {
    state: 'loading',
    updating: false,
    refreshFailed: false,
  })

  await reject(1)
  store.watchDialog('A')

  assert.deepEqual(store.dialogView('A'), {
    state: 'loading',
    updating: false,
    refreshFailed: false,
  })

  await resolve(2)
  assert.equal(store.dialogView('A')?.state, 'ready')
})

await test('notifies subscribers when interest, results, freshness or refresh state change', async () => {
  const { store, emit, tick, resolve } = harness()
  const changes: string[] = []
  const stop = store.subscribe(() => {
    const view = store.dialogView('A')

    changes.push(view?.updating ? 'updating' : (view?.state ?? 'closed'))
  })
  const releaseFooter = store.watchFooter('A')
  const releaseDialog = store.watchDialog('A')

  await resolve(0)
  await resolve(1)
  emit({ type: 'session.compaction.ended', sessionID: 'A' })
  tick(500)
  await resolve(2)
  releaseDialog()
  stop()
  releaseFooter()

  assert.deepEqual(changes, [
    'closed',
    'loading',
    'loading',
    'ready',
    'ready',
    'updating',
    'ready',
    'closed',
  ])
})

await test('dispose unsubscribes once and stops timers, completions, watching and notifications', async () => {
  const { store, counts, emit, tick, timers, resolve, requests } = harness()
  let notifications = 0

  store.subscribe(() => {
    notifications += 1
  })

  const release = store.watchFooter('A')

  store.retry('A')
  store.watchDialog('B')
  await resolve(1)
  emit({ type: 'session.step.ended', sessionID: 'B' })
  const timer = [...timers.values()][0]!
  const beforeDispose = notifications

  store.dispose()
  store.dispose()
  release()
  store.watchFooter('A')()
  store.watchDialog('B')()
  store.retry('A')
  emit({ type: 'config.updated' })
  assert.equal(timers.size, 0)
  tick(500)
  timer.callback()
  await resolve(0)
  assert.equal(requests.length, 2)
  assert.equal(notifications, beforeDispose)
  assert.equal(store.footerView('A', model), undefined)
  assert.equal(store.dialogView('B'), undefined)
  assert.deepEqual(counts(), { subscriptions: 1, unsubscriptions: 1 })
})
