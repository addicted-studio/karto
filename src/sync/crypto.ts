/**
 * The keys of a synced folder. One random 32-byte vault key lives on the person's devices and never reaches the
 * server; everything else is derived from it with HKDF, so pairing a phone is handing over one string.
 * The server sees: an opaque file id (HMAC of the path), a keyed content hash, ciphertext, sizes and times.
 * Sealed values use AES-256-GCM laid out as nonce ‖ ciphertext ‖ tag, which is CryptoKit's `combined` form.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const NONCE_BYTES = 12
const TAG_BYTES = 16
const PAIRING_PREFIX = 'flow-sync:v1:'

export interface VaultKeys {
  /** Bearer token for the server; the server keeps only its SHA-256. */
  token: string
  id: Buffer
  hash: Buffer
  content: Buffer
}

export interface Pairing {
  server: string
  vault: string
  key: Buffer
}

export function newVaultKey(): Buffer {
  return randomBytes(32)
}

export function newVaultId(): string {
  return randomUUID()
}

export function deriveKeys(vaultKey: Buffer): VaultKeys {
  if (vaultKey.length !== 32) throw new Error('A vault key is 32 bytes')
  const derive = (label: string): Buffer => Buffer.from(hkdfSync('sha256', vaultKey, Buffer.alloc(0), `flow-sync/v1/${label}`, 32))
  return { token: derive('auth').toString('base64url'), id: derive('id'), hash: derive('hash'), content: derive('content') }
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function sameSecret(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The server's name for a path: stable, and tells nothing about the path. */
export function fileIdOf(keys: VaultKeys, path: string): string {
  return createHmac('sha256', keys.id).update(path.normalize('NFC')).digest('hex')
}

/** Keyed, so the server cannot test a guess at a note's text against the hash. */
export function contentHash(keys: VaultKeys, bytes: Buffer): string {
  return createHmac('sha256', keys.hash).update(bytes).digest('hex')
}

/** `aad` binds the ciphertext to its file, so a server cannot serve one file's content as another's. */
export function seal(keys: VaultKeys, plain: Buffer, aad: string): string {
  const nonce = randomBytes(NONCE_BYTES)
  const cipher = createCipheriv('aes-256-gcm', keys.content, nonce)
  cipher.setAAD(Buffer.from(aad))
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64')
}

export function open(keys: VaultKeys, sealed: string, aad: string): Buffer {
  const all = Buffer.from(sealed, 'base64')
  if (all.length < NONCE_BYTES + TAG_BYTES) throw new Error('The sealed value is too short')
  const decipher = createDecipheriv('aes-256-gcm', keys.content, all.subarray(0, NONCE_BYTES))
  decipher.setAAD(Buffer.from(aad))
  decipher.setAuthTag(all.subarray(all.length - TAG_BYTES))
  return Buffer.concat([decipher.update(all.subarray(NONCE_BYTES, all.length - TAG_BYTES)), decipher.final()])
}

/** What a second device needs, as one string (shown as a QR code). */
export function pairingString(pairing: Pairing): string {
  return PAIRING_PREFIX + Buffer.from(JSON.stringify({ s: pairing.server, v: pairing.vault, k: pairing.key.toString('base64url') })).toString('base64url')
}

export function parsePairing(text: string): Pairing | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith(PAIRING_PREFIX)) return null
  try {
    const value = JSON.parse(Buffer.from(trimmed.slice(PAIRING_PREFIX.length), 'base64url').toString('utf8')) as Record<string, unknown>
    if (typeof value.s !== 'string' || typeof value.v !== 'string' || typeof value.k !== 'string') return null
    const key = Buffer.from(value.k, 'base64url')
    if (key.length !== 32 || !/^https?:\/\//.test(value.s)) return null
    return { server: value.s.replace(/\/+$/, ''), vault: value.v, key }
  } catch {
    return null
  }
}
