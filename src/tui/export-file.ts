import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportFileName } from '../core/export.ts'

function alreadyExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

export async function saveExportFile(sessionID: string, now: Date, json: string): Promise<string> {
  const directory = tmpdir()

  async function write(retry: boolean) {
    const path = join(directory, exportFileName(sessionID, now, retry))

    await writeFile(path, json, { flag: 'wx', mode: 0o600 })

    return path
  }

  try {
    return await write(false)
  } catch (error) {
    if (!alreadyExists(error)) {
      throw error
    }

    return await write(true)
  }
}
