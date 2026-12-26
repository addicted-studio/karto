import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import type { ClaudeKeyStatus } from '../shared/ipc'

/**
 * The user's Anthropic API key for Claude helpers. safeStorage encrypts it with a key macOS keeps in
 * the Keychain, so the file on disk is useless without this Mac's login. The key never goes to the
 * window: the renderer only learns whether one is saved.
 */

function keyFile(supportDirectory: string): string {
  return join(supportDirectory, 'claude-api-key.bin')
}

export function claudeKeyStatus(supportDirectory: string): ClaudeKeyStatus {
  if (!safeStorage.isEncryptionAvailable()) {
    return { saved: false, available: false, message: 'This Mac cannot store the key safely right now, so Karto will not save it' }
  }
  return { saved: existsSync(keyFile(supportDirectory)), available: true, message: null }
}

export function readClaudeKey(supportDirectory: string): string | null {
  const file = keyFile(supportDirectory)
  if (!existsSync(file) || !safeStorage.isEncryptionAvailable()) return null
  try {
    const key = safeStorage.decryptString(readFileSync(file)).trim()
    return key.length > 0 ? key : null
  } catch {
    return null
  }
}

export function saveClaudeKey(supportDirectory: string, key: unknown): ClaudeKeyStatus {
  if (typeof key !== 'string' || !/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key.trim())) {
    return { ...claudeKeyStatus(supportDirectory), message: 'That does not look like an Anthropic API key. It starts with sk-ant-.' }
  }
  if (!safeStorage.isEncryptionAvailable()) return claudeKeyStatus(supportDirectory)
  mkdirSync(supportDirectory, { recursive: true })
  const file = keyFile(supportDirectory)
  writeFileSync(file, safeStorage.encryptString(key.trim()), { mode: 0o600 })
  chmodSync(file, 0o600)
  return claudeKeyStatus(supportDirectory)
}

export function clearClaudeKey(supportDirectory: string): ClaudeKeyStatus {
  rmSync(keyFile(supportDirectory), { force: true })
  return claudeKeyStatus(supportDirectory)
}
