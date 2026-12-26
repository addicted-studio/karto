/** Sync settings beside settings.json: which server, which vault, for which folder. The vault key is kept apart, encrypted. */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface SyncSettings {
  server: string
  vault: string
  /** This device's name as the other devices see it. */
  device: string
  /** The folder this sync was set up for; another folder opened in Karto is not synced to it. */
  root: string
}

export function syncSettingsPath(directory: string): string {
  return join(directory, 'sync.json')
}

export function readSyncSettings(directory: string): SyncSettings | null {
  try {
    const parsed = JSON.parse(readFileSync(syncSettingsPath(directory), 'utf8')) as Record<string, unknown>
    if (typeof parsed.server !== 'string' || typeof parsed.vault !== 'string' || typeof parsed.device !== 'string' || typeof parsed.root !== 'string') return null
    return { server: parsed.server, vault: parsed.vault, device: parsed.device, root: parsed.root }
  } catch {
    return null
  }
}

export function writeSyncSettings(directory: string, settings: SyncSettings): void {
  mkdirSync(directory, { recursive: true })
  const target = syncSettingsPath(directory)
  writeFileSync(`${target}.tmp`, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(`${target}.tmp`, target)
}

export function clearSyncSettings(directory: string): void {
  rmSync(syncSettingsPath(directory), { force: true })
}

/** A server address as typed, tidied; null when it is not one. Plain http is for this machine only. */
export function normalizeServer(text: string): string | null {
  const trimmed = text.trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }
  if (url.protocol === 'https:') return trimmed
  if (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return trimmed
  return null
}
