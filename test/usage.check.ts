import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseUsage,
  triggerFields,
  type ModelRef,
  type ServerUsage,
  type TriggerFields,
} from '../src/core/usage.ts'
import fixture from './fixtures/context-usage-2.6.7.json' with { type: 'json' }

const model: ModelRef = { id: 'claude-x', providerID: 'anthropic' }

await test('extracts the window limit, compaction trigger and model', () => {
  const expected: TriggerFields = { limit: 200_000, trigger: 170_000, model }
  const info = { window: { limit: 200_000, compactionTrigger: 170_000, model }, steps: null }

  assert.deepEqual(triggerFields(info), expected)
})

await test('accepts an absent compaction trigger and a zero limit', () => {
  assert.deepEqual(triggerFields({ window: { limit: 0, model } }), {
    limit: 0,
    trigger: undefined,
    model,
  })
})

await test('accepts an absent model and a zero trigger', () => {
  assert.deepEqual(triggerFields({ window: { limit: 200_000, compactionTrigger: 0 } }), {
    limit: 200_000,
    trigger: 0,
    model: undefined,
  })
})

await test('requires a window with a non-negative integer limit', () => {
  assert.equal(triggerFields(null), undefined)
  assert.equal(triggerFields({ window: [] }), undefined)
  assert.equal(triggerFields({ window: { compactionTrigger: 150_000 } }), undefined)

  for (const limit of [-1, 2.5, Infinity, '200000']) {
    assert.equal(triggerFields({ window: { limit } }), undefined)
  }
})

await test('rejects a present model with invalid fields', () => {
  for (const model of [{ id: 'claude-x' }, { id: 1, providerID: 'anthropic' }, null, undefined]) {
    assert.equal(triggerFields({ window: { limit: 200_000, model } }), undefined)
  }
})

await test('rejects a present compaction trigger that is not a non-negative integer', () => {
  for (const compactionTrigger of [-1, 2.5, NaN, '150000', undefined]) {
    assert.equal(triggerFields({ window: { limit: 200_000, compactionTrigger } }), undefined)
  }
})

const emptyCounts = { input: 0, cacheRead: 0, cacheWrite: 0 }
const minimal: ServerUsage = {
  throughSeq: 0,
  window: { measured: 120, limit: 100 },
  cache: { last: emptyCounts, session: emptyCounts },
  buckets: [],
  steps: [],
}
const bucket = {
  id: 'custom',
  tokens: 5,
  count: 1,
  items: [{ id: 'item', label: 'Item', tokens: 5 }],
}
const step = { seq: 6, prompt: 10, cacheRead: 7, delta: -4, primary: 'custom', label: 'Step' }

await test('parses the recorded 2.6.7 response and discards extra fields at every depth', () => {
  const usage = parseUsage(fixture)

  assert.ok(usage)
  assert.equal(usage.throughSeq, 1236)
  assert.equal(usage.window.measured, 117_244)
  assert.equal(usage.window.limit, 432_000)
  assert.equal(usage.window.compactionTrigger, 367_200)
  assert.equal(usage.window.reserve, 64_800)
  assert.deepEqual(usage.window.model, { id: 'example-model', providerID: 'example' })
  assert.equal(usage.cache.session.cacheRead, 2_246_589)
  assert.equal(usage.buckets.length, 12)
  assert.equal(usage.steps.length, 26)
  assert.equal('prompt' in usage || 'media' in usage || 'compacted' in usage, false)
  assert.equal('lastOutput' in usage.window, false)
  assert.equal('misses' in usage.cache, false)
  assert.equal('chars' in usage.buckets[0]!.items[0]!, false)
  assert.equal('ref' in usage.buckets[0]!.items[0]!, false)
  assert.equal('messageID' in usage.steps[0]!, false)
})

await test('accepts only the required fields and allows empty data and measured above limit', () => {
  assert.deepEqual(parseUsage(minimal), minimal)
})

await test('preserves unknown bucket and primary IDs and negative integer deltas', () => {
  const usage = { ...minimal, buckets: [bucket], steps: [step] }

  assert.deepEqual(parseUsage(usage), usage)
})

await test('rejects missing required fields', () => {
  assert.equal(parseUsage({ ...minimal, steps: undefined }), null)
  assert.equal(parseUsage({ ...minimal, window: { limit: 0 } }), null)
  assert.equal(parseUsage({ ...minimal, cache: { session: emptyCounts } }), null)
  assert.equal(parseUsage({ ...minimal, buckets: [{ ...bucket, items: undefined }] }), null)
  assert.equal(parseUsage({ ...minimal, steps: [{ ...step, label: undefined }] }), null)
})

await test('rejects negative counts and non-integer tokens or deltas', () => {
  assert.equal(parseUsage({ ...minimal, buckets: [{ ...bucket, count: -1 }] }), null)
  assert.equal(parseUsage({ ...minimal, buckets: [{ ...bucket, tokens: 2.5 }] }), null)
  assert.equal(parseUsage({ ...minimal, steps: [{ ...step, seq: -1 }] }), null)
  assert.equal(parseUsage({ ...minimal, steps: [{ ...step, delta: Infinity }] }), null)
  assert.equal(parseUsage({ ...minimal, steps: [{ ...step, delta: -1.5 }] }), null)
})

await test('rejects mistyped optional fields at every level', () => {
  const { window } = minimal

  assert.equal(parseUsage({ ...minimal, window: { ...window, reserve: -1 } }), null)
  assert.equal(parseUsage({ ...minimal, window: { ...window, compactionTrigger: '10' } }), null)
  assert.equal(parseUsage({ ...minimal, window: { ...window, model: { id: 'x' } } }), null)
  assert.equal(parseUsage({ ...minimal, buckets: [{ ...bucket, inTok: '5' }] }), null)

  assert.equal(
    parseUsage({
      ...minimal,
      buckets: [{ ...bucket, items: [{ ...bucket.items[0], outTok: null }] }],
    }),
    null,
  )

  assert.equal(parseUsage({ ...minimal, steps: [{ ...step, primary: undefined }] }), null)
})

await test('rejects duplicate bucket IDs', () => {
  assert.equal(parseUsage({ ...minimal, buckets: [bucket, { ...bucket, tokens: 10 }] }), null)
})
