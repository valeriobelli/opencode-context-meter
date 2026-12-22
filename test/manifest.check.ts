import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

void test('src/plugin.toml has the package version', async () => {
  const { version } = JSON.parse(await read('../package.json')) as { version: string }
  const manifest = await read('../src/plugin.toml')

  assert.match(manifest, new RegExp(`^version = "${version.replaceAll('.', '\\.')}"$`, 'm'))
})
