import { readFile, writeFile } from 'node:fs/promises'

const manifest = new URL('../src/plugin.toml', import.meta.url)
const { version } = JSON.parse(
  await readFile(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }
const toml = await readFile(manifest, 'utf8')

await writeFile(manifest, toml.replace(/^version = ".*"$/m, `version = ${JSON.stringify(version)}`))
