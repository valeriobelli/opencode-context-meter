import assert from 'node:assert/strict'
import { test } from 'node:test'
import { distribute } from '../src/core/distribute.ts'

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

await test('parts add up exactly to the total', () => {
  const parts = distribute([1, 1, 1], 10)
  const sorted = parts.toSorted((a, b) => a - b)

  assert.equal(sum(parts), 10)
  assert.deepEqual(sorted, [3, 3, 4])
})

await test('keeps the order of sizes', () => {
  const parts = distribute([50, 30, 20], 7)

  assert.ok(parts[0]! >= parts[1]! && parts[1]! >= parts[2]!)
  assert.equal(sum(parts), 7)
})

await test('zero values get nothing', () => {
  assert.deepEqual(distribute([0, 5, 0], 3), [0, 3, 0])
})

await test('empty input and zero totals', () => {
  assert.deepEqual(distribute([], 5), [])
  assert.deepEqual(distribute([0, 0], 5), [0, 0])
  assert.deepEqual(distribute([2, 3], 0), [0, 0])
})
