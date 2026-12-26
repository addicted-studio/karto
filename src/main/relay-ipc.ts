/**
 * Claude on the web and phone, as Karto runs it: the relay's id and secret for this Mac, one connection for the
 * relay's calls (so the Agents log and the helper's zone apply), the socket to the relay while it is on, and
 * the sign-ins waiting for the person to allow their code. The secret is encrypted with safeStorage.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, ipcMain, Notification, safeStorage, shell } from 'electron'
import { ensureVault } from '../domain/flow-store'
import { createConnection, findConnection, updateConnection } from '../mcp/connections'
import { RelayClient } from '../mcp/relay-client'
import { IPC } from '../shared/ipc'
import { claudeConnectLink, HOSTED_RELAY_SERVER, relayAddress, type RelayConsentView, type RelayStatus } from '../shared/relay'
import { onlineOffered } from '../storage/online'
import { readLocalSettings } from '../storage/settings'
import { CONSENT_TTL_MS } from '../relay/protocol'

interface RelaySettings {
  server: string
  relayId: string
  enabled: boolean
  registered: boolean
  connectionId: string | null
  helperId: string | null
}

export function registerRelayIpc(settingsDirectory: string, notify: () => void): { stop: () => void } {
  const settingsFile = join(settingsDirectory, 'relay.json')
  const secretFile = join(settingsDirectory, process.env.FLOW_E2E === '1' ? 'relay-secret.e2e' : 'relay-secret.bin')
  const plain = process.env.FLOW_E2E === '1'
  const canKeep = (): boolean => plain || safeStorage.isEncryptionAvailable()
  const server = (process.env.FLOW_RELAY_SERVER ?? HOSTED_RELAY_SERVER).replace(/\/+$/, '')

  const readSettings = (): RelaySettings | null => {
    if (!existsSync(settingsFile)) return null
    try {
      const value = JSON.parse(readFileSync(settingsFile, 'utf8')) as Partial<RelaySettings>
      if (typeof value.relayId !== 'string' || typeof value.server !== 'string') return null
      return { server: value.server, relayId: value.relayId, enabled: value.enabled === true, registered: value.registered === true, connectionId: typeof value.connectionId === 'string' ? value.connectionId : null, helperId: typeof value.helperId === 'string' ? value.helperId : null }
    } catch {
      return null
    }
  }
  const writeSettings = (value: RelaySettings): void => {
    mkdirSync(settingsDirectory, { recursive: true })
    const temporary = `${settingsFile}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, settingsFile)
  }
  const readSecret = (): string | null => {
    if (!existsSync(secretFile) || !canKeep()) return null
    try {
      return plain ? readFileSync(secretFile, 'utf8').trim() : safeStorage.decryptString(readFileSync(secretFile)).trim()
    } catch {
      return null
    }
  }
  const writeSecret = (secret: string): void => {
    mkdirSync(settingsDirectory, { recursive: true })
    writeFileSync(secretFile, plain ? secret : safeStorage.encryptString(secret), { mode: 0o600 })
  }

  let client: RelayClient | null = null
  let consents: RelayConsentView[] = []
  let message: string | null = null

  const changed = (): void => {
    for (const open of BrowserWindow.getAllWindows()) if (!open.isDestroyed()) open.webContents.send(IPC.relayChanged)
    notify()
  }

  const begin = (settings: RelaySettings, secret: string): void => {
    client?.stop()
    client = new RelayClient({
      server: settings.server,
      relayId: settings.relayId,
      secret,
      supportDirectory: settingsDirectory,
      connectionId: () => readSettings()?.connectionId ?? null,
      onConsent: (consent) => {
        consents = [...consents.filter((item) => Date.parse(item.at) > Date.now() - CONSENT_TTL_MS), consent]
        if (Notification.isSupported()) new Notification({ title: `${consent.client} wants to connect to Karto`, body: `Allow it in Karto if the page shows ${consent.code}` }).show()
        changed()
      },
      onState: changed,
    })
    client.start()
  }

  const status = (): RelayStatus => {
    const settings = readSettings()
    consents = consents.filter((item) => Date.parse(item.at) > Date.now() - CONSENT_TTL_MS)
    return {
      offered: onlineOffered(settingsDirectory),
      available: canKeep(),
      enabled: settings?.enabled === true,
      url: settings ? relayAddress(settings.server, settings.relayId) : null,
      online: client?.online === true,
      helperId: settings?.helperId ?? null,
      consents,
      lastCallAt: client?.lastCallAt ?? (settings?.connectionId ? findConnection(settingsDirectory, settings.connectionId)?.lastCallAt ?? null : null),
      message: message ?? client?.lastError ?? null,
    }
  }

  const enable = async (helperId: string): Promise<RelayStatus> => {
    message = null
    if (!onlineOffered(settingsDirectory)) return status()
    if (!canKeep()) {
      message = 'This Mac cannot keep the relay’s key safely'
      return status()
    }
    const read = readLocalSettings(settingsDirectory)
    const vaultRoot = read.readable ? read.settings.vaultPath : null
    if (!vaultRoot) {
      message = 'Open a folder first'
      return status()
    }
    const ready = ensureVault(vaultRoot, settingsDirectory)
    if (!ready.ok) {
      message = ready.message
      return status()
    }
    const vaultId = ready.vaultId
    let settings = readSettings()
    let secret = readSecret()
    if (!settings || !secret || settings.server !== server) {
      secret = randomBytes(32).toString('base64url')
      writeSecret(secret)
      settings = { server, relayId: randomUUID(), enabled: false, registered: false, connectionId: null, helperId: null }
    }
    if (!settings.registered) {
      try {
        const response = await fetch(`${settings.server}/r/${settings.relayId}/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret_hash: createHash('sha256').update(secret).digest('hex') }),
          signal: AbortSignal.timeout(15_000),
        })
        if (response.status !== 200 && response.status !== 201) {
          const body = await response.json().catch(() => ({})) as { error?: string }
          message = body.error ?? `The relay answered ${response.status}`
          writeSettings(settings)
          return status()
        }
      } catch (error) {
        message = `The relay could not be reached: ${error instanceof Error ? error.message : String(error)}`
        writeSettings(settings)
        return status()
      }
      settings = { ...settings, registered: true }
    }
    // The relay's calls run under a connection of their own, so the Agents log and the helper's zone apply.
    const existing = settings.connectionId ? findConnection(settingsDirectory, settings.connectionId) : null
    let connectionId = existing && existing.vaultId === vaultId ? existing.id : null
    if (connectionId && existing && existing.helperId !== helperId) updateConnection(settingsDirectory, connectionId, { helperId })
    if (!connectionId) connectionId = createConnection(settingsDirectory, { client: 'claude-web', helperId, vaultId }).id
    settings = { ...settings, enabled: true, connectionId, helperId }
    writeSettings(settings)
    begin(settings, secret)
    return status()
  }

  ipcMain.handle(IPC.relayStatus, () => status())
  ipcMain.handle(IPC.relayEnable, (_event, helperId: unknown) => enable(typeof helperId === 'string' ? helperId : ''))
  ipcMain.handle(IPC.relayDisable, () => {
    const settings = readSettings()
    if (settings) writeSettings({ ...settings, enabled: false })
    client?.stop()
    client = null
    consents = []
    message = null
    return status()
  })
  ipcMain.handle(IPC.relayRevoke, () => {
    // Every sign-in on the relay ends: claude.ai gets 401 on its next call and has to sign in again.
    message = client?.send({ type: 'revoke' }) ? 'Every sign-in was revoked. Claude has to connect again' : 'Karto could not reach the relay. Try again when it shows Online'
    return status()
  })
  ipcMain.handle(IPC.relayConnect, async () => {
    const { enabled, url } = status()
    if (!enabled || !url) return status()
    try {
      await shell.openExternal(claudeConnectLink(url))
      message = null
    } catch {
      message = 'The browser did not open. Copy the address below instead'
    }
    return status()
  })
  ipcMain.handle(IPC.relayAnswer, (_event, input: unknown) => {
    const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
    const id = typeof record.id === 'string' ? record.id : ''
    const approve = record.approve === true
    if (!consents.some((item) => item.id === id)) return status()
    client?.send({ type: 'consent-answer', id, approve })
    consents = consents.filter((item) => item.id !== id)
    return status()
  })

  // On at launch when it was on before.
  const saved = readSettings()
  const secret = readSecret()
  if (saved?.enabled && saved.registered && secret) begin(saved, secret)

  return { stop: () => client?.stop() }
}
