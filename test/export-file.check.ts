import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { saveExportFile } from '../src/tui/export-file.ts'

const now = new Date('2026-12-24T01:02:03.004Z')
const mode = async (path: string) => (await stat(path)).mode & 0o777

// os.tmpdir() reads TMPDIR on every call, so each test points it at its own directory.
async function exportDirectory(t: { after(fn: () => Promise<void>): void }) {
  const previous = process.env.TMPDIR
  const directory = await mkdtemp(join(tmpdir(), 'export-file-'))

  process.env.TMPDIR = directory

  t.after(async () => {
    if (previous === undefined) {
      delete process.env.TMPDIR
    } else {
      process.env.TMPDIR = previous
    }

    await rm(directory, { recursive: true, force: true })
  })

  return directory
}

await test('writes a private file, retries once with -1, then rejects', async (t) => {
  const directory = await exportDirectory(t)
  const first = await saveExportFile('ses/a', now, '{"a":1}')
  const second = await saveExportFile('ses/a', now, '{"a":1}')

  assert.equal(first, join(directory, 'opencode-context-ses_a-20261224T010203004Z.json'))
  assert.equal(await readFile(first, 'utf8'), '{"a":1}')
  assert.equal(await mode(first), 0o600)
  assert.equal(second, join(directory, 'opencode-context-ses_a-20261224T010203004Z-1.json'))
  assert.equal(await mode(second), 0o600)
  await assert.rejects(saveExportFile('ses/a', now, '{}'), { code: 'EEXIST' })
})

await test('passes errors other than an existing file through unchanged', async (t) => {
  const directory = await exportDirectory(t)

  process.env.TMPDIR = join(directory, 'missing')
  await assert.rejects(saveExportFile('ses/a', now, '{}'), { code: 'ENOENT' })
})
