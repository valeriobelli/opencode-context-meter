import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  findAssistantUsage,
  footerLabel,
  footerState,
  promptTokensFromUsage,
  resolveUsage,
} from '../src/core/footer.ts'

const models = [
  { providerID: 'anthropic', id: 'claude-x', modelID: 'claude-x', limit: { context: 200_000 } },
  { providerID: 'openai', id: 'alias', modelID: 'gpt-y', limit: { context: 100_000 } },
]

const user = (created: number, text: string) => ({ type: 'user', text, time: { created } })
const assistant = (created: number, input: number, modelID = 'claude-x') => ({
  type: 'assistant',
  tokens: { input, cache: { read: 1000, write: 0 } },
  model: { providerID: 'anthropic', modelID },
  time: { created },
})

await test('resolves usage and limits from the latest assistant model', () => {
  const step = assistant(2, 49_000)
  const usage = resolveUsage([user(1, 'hi'), step], models, { providerID: 'openai', id: 'gpt-y' })

  assert.equal(usage.promptTokens, 50_000)
  assert.equal(usage.contextLimit, 200_000)
  assert.equal(usage.localLimit, 200_000)
  assert.equal(usage.modelLabel, 'anthropic/claude-x')
  assert.equal(usage.model, step.model)
  assert.equal(usage.assistantModel, step.model)
})

await test('falls back to the selected model before any usage is reported', () => {
  const selected = { providerID: 'openai', id: 'gpt-y' }
  const usage = resolveUsage([user(1, 'hi')], models, selected)

  assert.equal(usage.promptTokens, undefined)
  assert.equal(usage.localLimit, 100_000)
  assert.equal(usage.modelLabel, 'openai/gpt-y')
  assert.equal(usage.model, selected)
  assert.equal(usage.assistantModel, undefined)
})

await test('keeps provider-qualified model ids and tolerates unknown models', () => {
  assert.equal(
    resolveUsage([], models, { providerID: 'openai', modelID: 'openai/gpt-z' }).modelLabel,
    'openai/gpt-z',
  )
  assert.equal(resolveUsage([], models, { providerID: 'openai' }).modelLabel, 'openai')
  assert.equal(resolveUsage([], models, { providerID: 'openai' }).localLimit, undefined)
  assert.equal(resolveUsage([], undefined, undefined).modelLabel, undefined)
})

await test('labels the footer with percent, bar and pressure', () => {
  const low = footerState(resolveUsage([assistant(2, 49_000)], models, undefined), {})
  const urgent = footerState(resolveUsage([assistant(2, 169_000)], models, undefined), {})
  const unknown = footerState(resolveUsage([], models, undefined), {})

  assert.equal(footerLabel(low, low.pressure), 'ctx 25% ▰▰▱▱▱▱▱▱ low')
  assert.equal(urgent.pressure.status, 'urgent')
  assert.equal(footerLabel(unknown, unknown.pressure), 'ctx --')
})

await test('shows only tokens and pressure when the model has no known limit', () => {
  const missing = footerState(
    resolveUsage([assistant(2, 11_000, 'missing')], models, undefined),
    {},
  )

  assert.equal(footerLabel(missing, missing.pressure), 'ctx 12.0k unknown')
})

await test('ignores a zero input limit and uses the context limit', () => {
  const zeroLimit = [{ ...models[0]!, limit: { context: 200_000, input: 0 } }]
  const zero = footerState(resolveUsage([assistant(2, 11_000)], zeroLimit, undefined), {})

  assert.equal(footerLabel(zero, zero.pressure), 'ctx 6% ▱▱▱▱▱▱▱▱ low')
  assert.equal(zero.pressure.status, 'low')
  assert.equal(zero.pressure.threshold, 170_000)
})

await test('only uses assistant usage after the latest completed compaction', () => {
  const prior = { type: 'assistant', tokens: { input: 900 } }
  const completed = { type: 'compaction', status: 'completed' }
  const next = { type: 'assistant', tokens: { input: 100 } }

  assert.equal(findAssistantUsage([prior, completed]), undefined)
  assert.equal(findAssistantUsage([prior, completed, next]), next)
  assert.equal(findAssistantUsage([prior, { type: 'compaction', status: 'failed' }]), prior)
})

await test('sums input and both cache counts as prompt tokens', () => {
  assert.equal(promptTokensFromUsage({ input: 20, cache: { read: 70, write: 10 } }), 100)
})

await test('uses the smaller model limit for the footer and local pressure', () => {
  const inputLimit = [{ ...models[0]!, limit: { context: 200_000, input: 150_000 } }]
  const usage = resolveUsage([assistant(2, 74_000)], inputLimit, undefined)
  const state = footerState(usage, { buffer: 0 })

  assert.equal(usage.contextLimit, 200_000)
  assert.equal(state.contextPercent, 50)
  assert.deepEqual(state.pressure, { status: 'low', threshold: 150_000, percent: 50 })
})

await test('does not show invalid token counts', () => {
  const usage = resolveUsage([], models, { providerID: 'anthropic', id: 'claude-x' })

  for (const promptTokens of [NaN, -1, Infinity]) {
    const state = footerState({ ...usage, promptTokens }, {})

    assert.equal(footerLabel(state, state.pressure), 'ctx --')
  }
})

await test('rounds the token count before calculating the footer percent', () => {
  const usage = resolveUsage([assistant(2, 59_999.8)], models, undefined)
  const state = footerState(usage, { buffer: 0 })

  assert.equal(state.promptTokens, 61_000)
  assert.equal(state.contextPercent, 31)
})

await test('uses the supplied server limit and trigger, otherwise the local values', () => {
  const usage = resolveUsage([assistant(2, 59_000)], models, undefined)
  const server = footerState(usage, undefined, { trigger: 100_000, limit: 120_000 })
  const local = footerState(usage, { buffer: 0 })

  assert.equal(server.contextPercent, 50)
  assert.deepEqual(server.pressure, { status: 'low', threshold: 100_000, percent: 60 })
  assert.equal(local.contextPercent, 30)
  assert.deepEqual(local.pressure, { status: 'low', threshold: 200_000, percent: 30 })
})
