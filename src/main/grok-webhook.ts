import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { GrokWebhook } from '../agents/grok/run'
import type { GrokWebhookStatus } from '../shared/ipc'

/**
 * Grok Bot routine webhooks, one per helper: the "POST to" address and the key from the routine's
 * Webhook section. Anyone with both can start that routine, so they stay on this Mac, encrypted with
 * safeStorage (a key macOS keeps in the Keychain), and never go into the vault or to the window.
 */

function storeFile(supportDirectory: string): string {
  return join(supportDirectory, 'grok-webhooks.bin')
}

function readAll(supportDirectory: string): Record<string, GrokWebhook> {
  const file = storeFile(supportDirectory)
  if (!existsSync(file) || !safeStorage.isEncryptionAvailable()) return {}
  try {
    const parsed = JSON.parse(safeStorage.decryptString(readFileSync(file))) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, GrokWebhook> = {}
    for (const [helperId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const record = value as { url?: unknown; key?: unknown }
      if (typeof record?.url === 'string' && typeof record.key === 'string') out[helperId] = { url: record.url, key: record.key }
    }
    return out
  } catch {
    return {}
  }
}

function writeAll(supportDirectory: string, hooks: Record<string, GrokWebhook>): void {
  mkdirSync(supportDirectory, { recursive: true })
  const file = storeFile(supportDirectory)
  writeFileSync(file, safeStorage.encryptString(JSON.stringify(hooks)), { mode: 0o600 })
  chmodSync(file, 0o600)
}

export function readGrokWebhook(supportDirectory: string, helperId: string): GrokWebhook | null {
  return readAll(supportDirectory)[helperId] ?? null
}

export function grokWebhookStatus(supportDirectory: string, helperId: string): GrokWebhookStatus {
  if (!safeStorage.isEncryptionAvailable()) {
    return { saved: false, host: null, available: false, message: 'This Mac cannot store the webhook safely right now, so Karto will not save it' }
  }
  const hook = readGrokWebhook(supportDirectory, helperId)
  return { saved: Boolean(hook), host: hook ? new URL(hook.url).host : null, available: true, message: null }
}

export function saveGrokWebhook(supportDirectory: string, helperId: unknown, url: unknown, key: unknown): GrokWebhookStatus {
  if (typeof helperId !== 'string' || helperId.length === 0) {
    return { saved: false, host: null, available: true, message: 'That agent could not be read' }
  }
  const refuse = (message: string): GrokWebhookStatus => ({ ...grokWebhookStatus(supportDirectory, helperId), message })
  const address = typeof url === 'string' ? url.trim() : ''
  const secret = typeof key === 'string' ? key.trim() : ''
  if (!webhookAddressOk(address)) return refuse('Paste the address from the routine’s “POST to” field. It starts with https://.')
  // The key goes into an HTTP header, so a line break or space would change the request.
  if (secret.length === 0 || secret.length > 1000 || /\s/.test(secret)) return refuse('Paste the routine’s key on its own, without spaces or “Bearer”')
  if (!safeStorage.isEncryptionAvailable()) return grokWebhookStatus(supportDirectory, helperId)
  writeAll(supportDirectory, { ...readAll(supportDirectory), [helperId]: { url: address, key: secret } })
  return grokWebhookStatus(supportDirectory, helperId)
}

export function clearGrokWebhook(supportDirectory: string, helperId: unknown): GrokWebhookStatus {
  if (typeof helperId !== 'string') return { saved: false, host: null, available: true, message: null }
  const hooks = readAll(supportDirectory)
  delete hooks[helperId]
  if (safeStorage.isEncryptionAvailable()) writeAll(supportDirectory, hooks)
  return grokWebhookStatus(supportDirectory, helperId)
}

/** https only. Plain http is allowed for a server on this Mac, which is how the checks run. */
export function webhookAddressOk(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  } catch {
    return false
  }
}
