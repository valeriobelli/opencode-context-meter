import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createConfigCache } from '../src/tui/config-cache.ts'

type Config = { readonly auto?: boolean }

const repo = { directory: '/repo' }

function harness() {
  const reads: ReturnType<typeof Promise.withResolvers<Config>>[] = []
  let changes = 0
  const cache = createConfigCache<typeof repo, Config>({
    read() {
      const read = Promise.withResolvers<Config>()

      reads.push(read)

      return read.promise
    },
    onChange() {
      changes += 1
    },
  })
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  return { cache, reads, settle, changes: () => changes }
}

await test('retries a directory whose read failed and caches the next success', async () => {
  const { cache, reads, settle, changes } = harness()

  cache.load(repo)
  await settle()
  reads[0]!.reject(new Error('server restarting'))
  await settle()

  assert.equal(cache.get(repo), undefined)
  assert.equal(changes(), 0)

  cache.load(repo)
  await settle()
  reads[1]!.resolve({ auto: false })
  await settle()

  assert.equal(reads.length, 2)
  assert.deepEqual(cache.get(repo), { auto: false })
  assert.equal(changes(), 1)
})

await test('reads a directory once while a read runs and once it is cached', async () => {
  const { cache, reads, settle } = harness()

  cache.load(repo)
  cache.load(repo)
  await settle()
  reads[0]!.resolve({})
  await settle()
  cache.load(repo)
  await settle()

  assert.equal(reads.length, 1)
})

await test('drops a read that finishes after invalidate and reads again on the next load', async () => {
  const { cache, reads, settle, changes } = harness()

  cache.load(repo)
  await settle()
  cache.invalidate()
  reads[0]!.resolve({ auto: true })
  await settle()

  assert.equal(cache.get(repo), undefined)
  assert.equal(changes(), 1)

  cache.load(repo)
  await settle()

  assert.equal(reads.length, 2)
})

await test('treats a read that throws synchronously as a failed read', async () => {
  let calls = 0
  const cache = createConfigCache<typeof repo, Config>({
    read() {
      calls += 1
      throw new Error('no client')
    },
    onChange() {},
  })

  cache.load(repo)
  await new Promise((resolve) => setImmediate(resolve))
  cache.load(repo)
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(calls, 2)
  assert.equal(cache.get(repo), undefined)
})
