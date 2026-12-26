/**
 * Pockets: small shelves beside the chat where files sit as icons, to be copied (⌘C) or dragged into any
 * app, the way a file on the desktop is. A pocket holds references, never copies: a note of the folder by
 * its vault-relative path, anything else by its absolute path. Kept in `.karto/pocket.json`, so pockets move
 * with the folder and land in its history.
 */
import { randomUUID } from 'node:crypto'
import { isAbsolute, join, relative, sep } from 'node:path'
import { captureNotePath, captureNoteText } from './capture'
import { ensureVault } from './flow-store'
import { readFileRevision } from './revision'
import { writeAtomic } from './write-service'

export interface PocketItem {
  id: string
  /** Vault-relative with `/` for a file of the folder; absolute for anything outside. */
  path: string
  addedAt: string
}

export interface Pocket {
  id: string
  name: string
  /** False when the user keeps this pocket to themselves: agents neither list nor read it. */
  agents: boolean
  items: PocketItem[]
}

export interface PocketFile {
  pockets: Pocket[]
}

export const DEFAULT_POCKET_NAME = 'Pocket'
/** The first pocket's id is fixed, so a folder with no pocket.json yet answers the same id on every read. */
export const DEFAULT_POCKET_ID = 'pocket'

export function pocketPath(vaultRoot: string): string {
  return join(vaultRoot, '.karto', 'pocket.json')
}

export function emptyPockets(): PocketFile {
  return { pockets: [{ id: DEFAULT_POCKET_ID, name: DEFAULT_POCKET_NAME, agents: true, items: [] }] }
}

export function readPockets(vaultRoot: string): PocketFile {
  const current = readFileRevision(pocketPath(vaultRoot))
  if (!current) return emptyPockets()
  try {
    const value = JSON.parse(current.bytes.toString('utf8')) as Record<string, unknown>
    if (value.schema !== 1 || !Array.isArray(value.pockets)) return emptyPockets()
    const pockets = (value.pockets as Array<Record<string, unknown>>).flatMap((entry) => {
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string') return []
      const items = Array.isArray(entry.items)
        ? (entry.items as Array<Record<string, unknown>>).flatMap((item) => (typeof item.id === 'string' && typeof item.path === 'string' && item.path.length > 0
          ? [{ id: item.id, path: item.path, addedAt: typeof item.added_at === 'string' ? item.added_at : '' }]
          : []))
        : []
      return [{ id: entry.id, name: entry.name, agents: entry.agents !== false, items }]
    })
    return pockets.length > 0 ? { pockets } : emptyPockets()
  } catch {
    return emptyPockets()
  }
}

export function writePockets(vaultRoot: string, supportDirectory: string, file: PocketFile): { ok: true } | { ok: false; message: string } {
  const vault = ensureVault(vaultRoot, supportDirectory)
  if (!vault.ok) return { ok: false, message: vault.message }
  const body = { schema: 1, pockets: file.pockets.map((pocket) => ({ id: pocket.id, name: pocket.name, agents: pocket.agents, items: pocket.items.map((item) => ({ id: item.id, path: item.path, added_at: item.addedAt })) })) }
  const target = pocketPath(vaultRoot)
  try {
    writeAtomic({ path: target, contents: Buffer.from(`${JSON.stringify(body, null, 2)}\n`, 'utf8'), baseRevision: readFileRevision(target)?.revision ?? null, backupsRoot: vault.backups })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Karto could not save the pockets' }
  }
}

/** A path as a pocket keeps it: inside the folder vault-relative with `/`, outside absolute. */
export function pocketPathFor(vaultRoot: string, path: string): string {
  if (!isAbsolute(path)) return path.split(sep).join('/')
  const inside = relative(vaultRoot, path)
  if (inside && !inside.startsWith('..') && !isAbsolute(inside)) return inside.split(sep).join('/')
  return path
}

/** The absolute path of an item. */
export function absolutePathOf(vaultRoot: string, item: PocketItem): string {
  return isAbsolute(item.path) ? item.path : join(vaultRoot, item.path)
}

export function isInsideVault(item: PocketItem): boolean {
  return !isAbsolute(item.path)
}

/** Adds a file to a pocket once; the same path twice is the one item. */
export function addItem(file: PocketFile, pocketId: string, path: string, now = new Date()): { file: PocketFile; item: PocketItem | null } {
  const pocket = file.pockets.find((entry) => entry.id === pocketId)
  if (!pocket) return { file, item: null }
  const existing = pocket.items.find((entry) => entry.path === path)
  if (existing) return { file, item: existing }
  const item: PocketItem = { id: randomUUID(), path, addedAt: now.toISOString() }
  return { file: { pockets: file.pockets.map((entry) => (entry.id === pocketId ? { ...entry, items: [...entry.items, item] } : entry)) }, item }
}

export function removeItem(file: PocketFile, itemId: string): PocketFile {
  return { pockets: file.pockets.map((pocket) => ({ ...pocket, items: pocket.items.filter((item) => item.id !== itemId) })) }
}

export function findItem(file: PocketFile, itemId: string): { pocket: Pocket; item: PocketItem } | null {
  for (const pocket of file.pockets) {
    const item = pocket.items.find((entry) => entry.id === itemId)
    if (item) return { pocket, item }
  }
  return null
}

export function addPocket(file: PocketFile, name: string): { file: PocketFile; pocket: Pocket | null } {
  const clean = name.trim().slice(0, 40)
  if (clean.length === 0) return { file, pocket: null }
  const pocket: Pocket = { id: randomUUID(), name: clean, agents: true, items: [] }
  return { file: { pockets: [...file.pockets, pocket] }, pocket }
}

export function renamePocket(file: PocketFile, pocketId: string, name: string): PocketFile {
  const clean = name.trim().slice(0, 40)
  if (clean.length === 0) return file
  return { pockets: file.pockets.map((pocket) => (pocket.id === pocketId ? { ...pocket, name: clean } : pocket)) }
}

/** Whether agents see a pocket through MCP. */
export function setPocketAgents(file: PocketFile, pocketId: string, agents: boolean): PocketFile {
  return { pockets: file.pockets.map((pocket) => (pocket.id === pocketId ? { ...pocket, agents } : pocket)) }
}

/**
 * A link dropped on a pocket becomes a note in `inbox/`, named like a capture: the title as a heading, the
 * address under it. Only http and https; null for anything else.
 */
export function linkNote(url: string, title: string, now: Date): { relativePath: string; text: string } | null {
  const address = url.trim()
  if (address.length === 0 || address.length > 2000 || /\s/.test(address)) return null
  let parsed: URL
  try {
    parsed = new URL(address)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  const fallback = `${parsed.hostname}${parsed.pathname === '/' ? '' : parsed.pathname}`
  const clean = title.replace(/\s+/g, ' ').trim().slice(0, 120)
  const heading = clean.length > 0 && clean !== address ? clean : fallback
  return { relativePath: captureNotePath(heading, now), text: captureNoteText(`# ${heading}\n\n${address}`, now) }
}

/** Removes a pocket; the last one stays, emptied, so there is always somewhere to drop a file. */
export function removePocket(file: PocketFile, pocketId: string): PocketFile {
  if (file.pockets.length <= 1) return { pockets: file.pockets.map((pocket) => (pocket.id === pocketId ? { ...pocket, items: [] } : pocket)) }
  return { pockets: file.pockets.filter((pocket) => pocket.id !== pocketId) }
}

/** A file moved by the pocket's order: `itemId` lands before `beforeId`, or last when `beforeId` is null. */
export function moveItem(file: PocketFile, pocketId: string, itemId: string, beforeId: string | null): PocketFile {
  return {
    pockets: file.pockets.map((pocket) => {
      if (pocket.id !== pocketId || beforeId === itemId) return pocket
      const moving = pocket.items.find((item) => item.id === itemId)
      if (!moving) return pocket
      const rest = pocket.items.filter((item) => item.id !== itemId)
      const at = beforeId ? rest.findIndex((item) => item.id === beforeId) : -1
      if (at < 0) return { ...pocket, items: [...rest, moving] }
      return { ...pocket, items: [...rest.slice(0, at), moving, ...rest.slice(at)] }
    }),
  }
}
