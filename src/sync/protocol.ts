/**
 * What travels between a device and the sync server. Plain JSON over HTTPS; a thin event stream says "there is
 * something new" and the device then asks for it. Every field the server reads is here; `meta` and `blob` are
 * sealed and opaque to it.
 */
import { z } from 'zod'

export const PROTOCOL_VERSION = 1
/** Larger files stay on the device that has them. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024
export const MAX_PUSH_BYTES = 24 * 1024 * 1024
export const PAGE_BYTES = 4 * 1024 * 1024

const hex = z.string().regex(/^[0-9a-f]{64}$/)

export const changeSchema = z.object({
  fileId: hex,
  /** The hash of the version this change was made from; null when the device believes the file does not exist. */
  baseHash: hex.nullable(),
  /** The hash of the new content; null for a deletion. */
  hash: hex.nullable(),
  /** Sealed {path, mtimeMs}. Kept for deletions too, so a device can tell which path went. */
  meta: z.string().min(1).max(8192),
  /** Sealed content; null for a deletion. */
  blob: z.string().max(Math.ceil((MAX_FILE_BYTES + 64) / 3) * 4).nullable(),
})
export type Change = z.infer<typeof changeSchema>

export const pushSchema = z.object({
  device: z.string().min(1).max(120),
  changes: z.array(changeSchema).min(1).max(500),
})
export type PushRequest = z.infer<typeof pushSchema>

export const registerSchema = z.object({
  vault: z.string().uuid(),
  tokenHash: hex,
})

export interface SyncRecord {
  seq: number
  fileId: string
  hash: string | null
  meta: string
  blob: string | null
  device: string
  at: string
}

export type PushResult =
  | { fileId: string; status: 'ok'; seq: number }
  | { fileId: string; status: 'same'; seq: number }
  | { fileId: string; status: 'conflict'; current: SyncRecord | null }

export interface PushResponse {
  results: PushResult[]
  seq: number
}

export interface ChangesResponse {
  records: SyncRecord[]
  /** The cursor to ask from next time. */
  seq: number
  more: boolean
}
