import assert from 'node:assert/strict'
import { test } from 'node:test'
import { triggerFields, type ModelRef, type TriggerFields } from '../src/core/usage'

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
