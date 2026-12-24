import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactionPressure } from '../src/core/advice.ts'
import { resolvePressure } from '../src/core/pressure.ts'

const serverPressure = { tokens: 85_000, trigger: 100_000, limits: undefined }

await test('local auto false takes precedence over a valid trigger', () => {
  assert.deepEqual(resolvePressure({ ...serverPressure, config: { auto: false } }), {
    status: 'disabled',
  })
})

await test('uses a valid trigger before local config loads', () => {
  assert.deepEqual(resolvePressure({ ...serverPressure, config: undefined }), {
    status: 'warning',
    threshold: 100_000,
    percent: 85,
  })
})

await test('uses the local estimate when no valid trigger is supplied', () => {
  const config = {}
  const limits = { context: 200_000 }
  const tokens = 85_000
  const expected = compactionPressure({ config, limits, promptTokens: tokens })

  assert.deepEqual(resolvePressure({ tokens, trigger: undefined, config, limits }), expected)
  assert.deepEqual(resolvePressure({ tokens, trigger: 0, config, limits }), expected)
})

await test('pressure is unknown without a trigger or local config', () => {
  assert.deepEqual(
    resolvePressure({
      tokens: 85_000,
      trigger: undefined,
      config: undefined,
      limits: { context: 200_000 },
    }),
    { status: 'unknown' },
  )
})
