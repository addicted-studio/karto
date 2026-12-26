/**
 * Sync as Karto runs it: one client for the open folder, a round whenever the folder changes here, whenever the
 * server says there is something new, and every few minutes besides. A file edited on two devices is merged
 * when the edits are apart; what does not merge waits in Settings → Sync for the person to choose.
 * The vault key is encrypted with safeStorage and is not in the folder.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { ipcMain, safeStorage } from 'electron'
import { IPC } from '../shared/ipc'
import { HOSTED_SYNC_SERVER, type SyncPairingResult, type SyncStatus } from '../shared/sync'
import { onlineOffered } from '../storage/online'
import { readLocalSettings } from '../storage/settings'
import { clearSyncSettings, normalizeServer, readSyncSettings, writeSyncSettings, type SyncSettings } from '../storage/sync-settings'
import { SyncClient, type SyncReport } from '../sync/client'
import { newVaultId, newVaultKey, pairingString, parsePairing } from '../sync/crypto'
import { mergeText } from '../sync/merge'

const CHANGE_DELAY_MS = 2_000
const INTERVAL_MS = 5 * 60_000

export interface SyncController {
  /** The folder changed on this device. */
  folderChanged(): void
  stop(): void
}

export function registerSyncIpc(settingsDirectory: string, notify: () => void): SyncController {
  // Under the end-to-end tests there is no Keychain to ask; the key sits in the test's own temporary directory.
  const plainKey = process.env.FLOW_E2E === '1'
  const keyFile = join(settingsDirectory, plainKey ? 'sync-key.e2e' : 'sync-key.bin')
  const canKeep = (): boolean => plainKey || safeStorage.isEncryptionAvailable()
  const readKey = (): Buffer | null => {
    if (!existsSync(keyFile) || !canKeep()) return null
    try {
      const key = Buffer.from(plainKey ? readFileSync(keyFile, 'utf8') : safeStorage.decryptString(readFileSync(keyFile)), 'base64')
      return key.length === 32 ? key : null
    } catch {
      return null
    }
  }
  const writeKey = (key: Buffer): void => {
    mkdirSync(settingsDirectory, { recursive: true })
    const text = key.toString('base64')
    writeFileSync(keyFile, plainKey ? text : safeStorage.encryptString(text), { mode: 0o600 })
  }
  const vaultRoot = (): string | null => {
    const read = readLocalSettings(settingsDirectory)
    return read.readable ? read.settings.vaultPath : null
  }

  let client: SyncClient | null = null
  let clientFor: string | null = null
  let stopWatching: (() => void) | null = null
  let timer: NodeJS.Timeout | null = null
  let syncing = false
  let again = false
  let lastSyncAt: number | null = null
  let lastSummary: string | null = null
  let message: string | null = null
  let failed = false
  let usage: SyncStatus['usage'] = null
  // The end-to-end tests point "Turn on sync" at their own server.
  const hosted = normalizeServer(process.env.FLOW_SYNC_HOSTED ?? HOSTED_SYNC_SERVER) ?? HOSTED_SYNC_SERVER

  const drop = (): void => {
    stopWatching?.()
    stopWatching = null
    client = null
    clientFor = null
  }

  /** The client for the folder that is open, when sync is set up for it. */
  const current = (): { client: SyncClient; settings: SyncSettings } | null => {
    const settings = readSyncSettings(settingsDirectory)
    const root = vaultRoot()
    const key = settings ? readKey() : null
    if (!settings || !key || !root || root !== settings.root) {
      drop()
      return null
    }
    const identity = `${settings.server}|${settings.vault}|${root}`
    if (!client || clientFor !== identity) {
      drop()
      client = new SyncClient({ root, stateDirectory: join(settingsDirectory, 'sync', settings.vault), server: settings.server, vault: settings.vault, vaultKey: key, device: settings.device })
      clientFor = identity
      stopWatching = client.watch(() => schedule(200))
    }
    return { client, settings }
  }

  const status = (): SyncStatus => {
    const settings = readSyncSettings(settingsDirectory)
    const root = vaultRoot()
    const active = current()
    return {
      offered: onlineOffered(settingsDirectory),
      available: canKeep(),
      configured: settings !== null,
      server: settings?.server ?? null,
      hosted: settings?.server === hosted,
      usage: active ? usage : null,
      device: settings?.device ?? null,
      otherFolder: settings && root !== settings.root ? settings.root : null,
      state: !active ? 'off' : syncing ? 'syncing' : failed ? 'error' : 'idle',
      lastSyncAt,
      lastSummary,
      conflicts: active ? active.client.conflicts().map((conflict) => ({ path: conflict.path, remoteDeleted: conflict.remoteHash === null, at: conflict.at })) : [],
      message,
    }
  }

  /** Merges what merges; returns how many conflicts were settled that way. */
  const mergeConflicts = (active: SyncClient): number => {
    let merged = 0
    for (const conflict of active.conflicts()) {
      const inputs = active.mergeInputs(conflict.path)
      if (!inputs || !inputs.local || !inputs.base || !inputs.remote) continue
      const result = mergeText(inputs.local, inputs.base, inputs.remote)
      if (!result.ok) continue
      active.resolveMerged(conflict.path, result.merged)
      merged += 1
    }
    return merged
  }

  const round = async (): Promise<void> => {
    const active = current()
    if (!active) return
    if (syncing) {
      again = true
      return
    }
    syncing = true
    notify()
    try {
      let report = await active.client.syncOnce()
      const merged = mergeConflicts(active.client)
      if (merged > 0) {
        const second = await active.client.syncOnce()
        report = { ...second, pulled: [...report.pulled, ...second.pulled], pushed: [...report.pushed, ...second.pushed], removedHere: [...report.removedHere, ...second.removedHere], removedThere: [...report.removedThere, ...second.removedThere] }
      }
      const summary = summarize(report, merged)
      if (summary) lastSummary = summary
      lastSyncAt = Date.now()
      failed = false
      message = null
      usage = await active.client.usage()
    } catch (error) {
      failed = true
      message = error instanceof Error ? friendly(error.message) : 'Sync failed'
    } finally {
      syncing = false
      notify()
      if (again) {
        again = false
        schedule(CHANGE_DELAY_MS)
      }
    }
  }

  function schedule(delay: number): void {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void round()
    }, delay)
  }

  const start = async (settings: SyncSettings, key: Buffer): Promise<SyncStatus> => {
    writeKey(key)
    writeSyncSettings(settingsDirectory, settings)
    lastSyncAt = null
    lastSummary = null
    await round()
    return status()
  }

  ipcMain.handle(IPC.syncStatus, () => status())

  ipcMain.handle(IPC.syncSetUp, async (_event, input: unknown) => {
    if (!onlineOffered(settingsDirectory)) return status()
    const root = vaultRoot()
    if (!root) return { ...status(), message: 'Open a folder first' }
    if (!canKeep()) return { ...status(), message: 'This Mac cannot store the key safely right now, so Karto will not set up sync' }
    const own = isRecord(input) && typeof input.server === 'string' && typeof input.serverKey === 'string' ? { server: input.server, serverKey: input.serverKey.trim() } : null
    if (input !== undefined && input !== null && !own) return status()
    const server = own ? normalizeServer(own.server) : hosted
    if (!server) return { ...status(), message: 'The server address has to start with https://. Plain http works only for this Mac itself' }
    const settings: SyncSettings = { server, vault: newVaultId(), device: deviceName(), root }
    const key = newVaultKey()
    try {
      await new SyncClient({ root, stateDirectory: join(settingsDirectory, 'sync', settings.vault), server, vault: settings.vault, vaultKey: key, device: settings.device }).register(own ? own.serverKey : undefined)
    } catch (error) {
      return { ...status(), message: error instanceof Error ? friendly(error.message) : 'The server refused' }
    }
    return start(settings, key)
  })

  ipcMain.handle(IPC.syncJoin, async (_event, code: unknown) => {
    if (!onlineOffered(settingsDirectory)) return status()
    const root = vaultRoot()
    if (!root) return { ...status(), message: 'Open a folder first' }
    if (!canKeep()) return { ...status(), message: 'This Mac cannot store the key safely right now, so Karto will not set up sync' }
    const pairing = typeof code === 'string' ? parsePairing(code) : null
    const server = pairing ? normalizeServer(pairing.server) : null
    if (!pairing || !server) return { ...status(), message: 'That is not a pairing code from Karto' }
    return start({ server, vault: pairing.vault, device: deviceName(), root }, pairing.key)
  })

  ipcMain.handle(IPC.syncNow, async () => {
    await round()
    return status()
  })

  ipcMain.handle(IPC.syncResolve, async (_event, input: unknown) => {
    const active = current()
    if (!active || !isRecord(input) || typeof input.path !== 'string' || (input.keep !== 'local' && input.keep !== 'remote')) return status()
    try {
      active.client.resolve(input.path, input.keep)
    } catch (error) {
      message = error instanceof Error ? error.message : 'That could not be settled'
      return status()
    }
    await round()
    return status()
  })

  ipcMain.handle(IPC.syncPairing, (): SyncPairingResult => {
    const settings = readSyncSettings(settingsDirectory)
    const key = readKey()
    if (!settings || !key) return { ok: false, code: null, message: 'Sync is not set up' }
    return { ok: true, code: pairingString({ server: settings.server, vault: settings.vault, key }), message: null }
  })

  // Turning sync off here leaves the folder as it is, and the server's copy for the other devices.
  ipcMain.handle(IPC.syncDisconnect, () => {
    const settings = readSyncSettings(settingsDirectory)
    drop()
    if (timer) clearTimeout(timer)
    timer = null
    clearSyncSettings(settingsDirectory)
    rmSync(keyFile, { force: true })
    if (settings) rmSync(join(settingsDirectory, 'sync', settings.vault), { recursive: true, force: true })
    lastSyncAt = null
    lastSummary = null
    message = null
    failed = false
    usage = null
    return status()
  })

  schedule(5_000)
  const interval = setInterval(() => void round(), INTERVAL_MS)

  return {
    folderChanged() {
      if (readSyncSettings(settingsDirectory)) schedule(CHANGE_DELAY_MS)
    },
    stop() {
      clearInterval(interval)
      if (timer) clearTimeout(timer)
      drop()
    },
  }
}

function summarize(report: SyncReport, merged: number): string | null {
  const parts: string[] = []
  const count = (items: number, one: string): void => {
    if (items > 0) parts.push(`${items} ${one}`)
  }
  count(report.pulled.length, 'received')
  count(report.pushed.length, 'sent')
  count(report.removedHere.length + report.removedThere.length, 'deleted')
  count(merged, 'merged')
  return parts.length > 0 ? parts.join(', ') : null
}

function friendly(text: string): string {
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|network/i.test(text)) return 'The sync server cannot be reached. Karto will try again'
  return text
}

function deviceName(): string {
  return hostname().replace(/\.local$/, '').slice(0, 80) || 'Mac'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
