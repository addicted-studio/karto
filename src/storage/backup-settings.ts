/** Backup settings beside settings.json: whether the folder keeps a history, and where it is backed up to. */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

export interface BackupSettings {
  /** Snapshots of the folder every few minutes; on by default. */
  history: boolean
  /** A folder the history and the files are copied to after each snapshot; null means none. */
  folder: string | null
}

const DEFAULTS: BackupSettings = { history: true, folder: null }

export function backupSettingsPath(directory: string): string {
  return join(directory, 'backup.json')
}

export function readBackupSettings(directory: string): BackupSettings {
  try {
    const parsed = JSON.parse(readFileSync(backupSettingsPath(directory), 'utf8')) as Record<string, unknown>
    return {
      history: parsed.history !== false,
      folder: typeof parsed.folder === 'string' && parsed.folder.trim().length > 0 ? parsed.folder : null,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export function writeBackupSettings(directory: string, settings: BackupSettings): void {
  mkdirSync(directory, { recursive: true })
  const target = backupSettingsPath(directory)
  const temporary = join(directory, `.backup.${randomBytes(8).toString('hex')}.tmp`)
  try {
    writeFileSync(temporary, `${JSON.stringify({ history: settings.history, folder: settings.folder }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, target)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // never made
    }
    throw error
  }
}
