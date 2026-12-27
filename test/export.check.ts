import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canCopy, exportDocument, exportFileName, stripText } from '../src/core/export.ts'
import fixture from './fixtures/context-usage-2.6.7.json' with { type: 'json' }

const now = new Date('2026-12-24T01:02:03.004Z')

await test('strips only text properties from nested objects and arrays without mutating them', () => {
  const input = { text: 'drop', label: 'keep', nested: [null, [{ text: 'drop', pretext: 'keep' }]] }

  assert.deepEqual(stripText(input), { label: 'keep', nested: [null, [{ pretext: 'keep' }]] })
  assert.equal(input.text, 'drop')
  assert.deepEqual(input.nested[1], [{ text: 'drop', pretext: 'keep' }])
})

await test('preserves the unparsed usage fields and removes text from both API responses', () => {
  const usage = { ...fixture, text: 'drop' }
  const raw = { parts: [{ text: 'drop', title: 'Shell', wire: { text: 'drop', name: 'run' } }] }

  assert.deepEqual(exportDocument({ now, usage, raw }), {
    exportedAt: '2026-12-24T01:02:03.004Z',
    usage: fixture,
    raw: { parts: [{ title: 'Shell', wire: { name: 'run' } }] },
  })
})

await test('marks unrecognised usage and includes the error when raw data could not be fetched', () => {
  const usage = [{ extra: true, text: 'drop' }]

  assert.deepEqual(
    exportDocument({ now, usage, unrecognised: true, rawError: 'Network unavailable' }),
    {
      exportedAt: '2026-12-24T01:02:03.004Z',
      usage: [{ extra: true }],
      unrecognised: true,
      rawError: 'Network unavailable',
    },
  )
})

await test('sanitises every non-filename character and appends the UTC stamp and retry suffix', () => {
  const id = '../ses-ABC_09/a:b'

  assert.equal(
    exportFileName(id, now, false),
    'opencode-context-___ses-ABC_09_a_b-20261224T010203004Z.json',
  )

  assert.equal(
    exportFileName(id, now, true),
    'opencode-context-___ses-ABC_09_a_b-20261224T010203004Z-1.json',
  )
})

await test('allows exactly 100,000 UTF-8 bytes and rejects 100,001', () => {
  const atLimit = 'é'.repeat(50_000)

  assert.equal(canCopy(atLimit), true)
  assert.equal(canCopy(`${atLimit}a`), false)
})
