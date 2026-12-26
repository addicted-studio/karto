/**
 * The order the person gave a folder's rows in the sidebar, kept in `.karto/order.json` by folder path, so no note
 * changes for it. A page's own `pages:` list comes first; this holds folders, pages with no note yet, and folders
 * another app keeps. Main process only.
 */
import { join } from 'node:path'
import { ensureVault, readJson, writeJson } from './flow-store'

type Orders = Record<string, string[]>

const key = (path: string): string => path.normalize('NFC').toLowerCase()
const bare = (name: string): string => key(name).replace(/\.md$/, '')

function load(vaultRoot: string): { ok: true; folders: Orders } | { ok: false; message: string } {
  const file = readJson(join(vaultRoot, '.karto', 'order.json'))
  if (file.kind === 'missing') return { ok: true, folders: {} }
  if (file.kind === 'error') return { ok: false, message: file.message }
  const value = file.value as { schema?: unknown; folders?: unknown } | null
  if (!value || typeof value !== 'object' || value.schema !== 1 || typeof value.folders !== 'object' || value.folders === null || Array.isArray(value.folders)) {
    return { ok: false, message: '.karto/order.json is not a Karto order list. Karto did not replace it' }
  }
  const folders: Orders = {}
  for (const [folder, names] of Object.entries(value.folders)) {
    if (Array.isArray(names)) folders[key(folder)] = names.filter((name): name is string => typeof name === 'string')
  }
  return { ok: true, folders }
}

/** Every saved order; none when the file is missing or cannot be read. */
export function readFolderOrders(vaultRoot: string): (folder: string) => string[] | null {
  const read = load(vaultRoot)
  return (folder) => (read.ok ? read.folders[key(folder)] ?? null : null)
}

/** Null once saved, else why not. */
export function writeFolderOrder(vaultRoot: string, supportDirectory: string, folder: string, names: readonly string[]): string | null {
  return change(vaultRoot, supportDirectory, (folders) => ({ ...folders, [key(folder)]: [...names] }))
}

/** A note took a new name and keeps its place. `withFolder`: the folder beside it was renamed too, and keeps its own order. */
export function renameInFolderOrders(vaultRoot: string, supportDirectory: string, fromNote: string, toNote: string, withFolder: boolean): string | null {
  const parts = (path: string): [string, string] => [path.slice(0, Math.max(0, path.lastIndexOf('/'))), path.slice(path.lastIndexOf('/') + 1)]
  const [parent, from] = parts(fromNote)
  const to = parts(toNote)[1]
  const fromFolder = bare(fromNote)
  const isIt = (name: string): boolean => (withFolder ? bare(name) === bare(from) : key(name) === key(from))
  const toFolder = key(toNote).replace(/\.md$/, '')
  return change(vaultRoot, supportDirectory, (folders) => {
    let touched = false
    const next: Orders = {}
    for (const [folder, names] of Object.entries(folders)) {
      const under = withFolder && (folder === fromFolder || folder.startsWith(`${fromFolder}/`))
      const here = folder === key(parent) && names.some(isIt)
      touched ||= under || here
      next[under ? `${toFolder}${folder.slice(fromFolder.length)}` : folder] = here
        ? names.map((name) => (!isIt(name) ? name : /\.md$/i.test(name) ? to : to.replace(/\.md$/i, '')))
        : names
    }
    return touched ? next : null
  })
}

/** Folders moved: each keeps its own order. Names stay in the list they left, so what comes back finds its place. */
export function moveFolderOrders(vaultRoot: string, supportDirectory: string, mapped: (path: string) => string): string | null {
  return change(vaultRoot, supportDirectory, (folders) => {
    const next = Object.fromEntries(Object.entries(folders).map(([folder, names]) => [folder ? key(mapped(folder)) : folder, names]))
    return Object.keys(next).some((folder) => !(folder in folders)) ? next : null
  })
}

function change(vaultRoot: string, supportDirectory: string, edit: (folders: Orders) => Orders | null): string | null {
  const read = load(vaultRoot)
  if (!read.ok) return read.message
  const next = edit(read.folders)
  if (!next) return null
  const vault = ensureVault(vaultRoot, supportDirectory)
  if (!vault.ok) return vault.message
  try {
    writeJson(join(vaultRoot, '.karto', 'order.json'), { schema: 1, folders: next }, vault.backups)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : 'The order could not be saved'
  }
}

/** The entries the person ordered first, in that order; the rest after them as they came. */
export function inOrder<T>(entries: readonly T[], nameOf: (entry: T) => string, order: readonly string[] | null): T[] {
  if (!order || order.length === 0) return [...entries]
  const exact = new Map(order.map((name, index) => [key(name), index]))
  const rank = (entry: T): number => exact.get(key(nameOf(entry))) ?? exact.get(bare(nameOf(entry))) ?? order.length
  return entries.map((entry) => ({ entry, rank: rank(entry) })).sort((a, b) => a.rank - b.rank).map((item) => item.entry)
}
