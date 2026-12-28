import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openDatabase } from './database'
import { readFileRevision, sha256 } from '../domain/revision'
import { isSkippedDirectoryName } from '../domain/vault-ignore'
import { listMarkdownPaths } from '../domain/vault-scan'
import { MAX_NOTE_BYTES } from '../domain/vault-tree'
import { parse as parseYaml } from 'yaml'
import { extractLinks, extractTags, linkTargetsOf, splitProperties } from '../domain/tags'

export interface IndexHit {
  path: string
  title: string
  snippet: string
}

export interface IndexTag {
  tag: string
  count: number
}

export interface IndexBacklink {
  path: string
  title: string
  context: string
}

export interface IndexNote {
  path: string
  title: string
  tags: string[]
  properties: Record<string, unknown>
  /** What the note links to: the lowercased target, and the line it is on. */
  links: Array<{ target: string; context: string }>
}

export interface IndexSyncResult {
  notes: number
  milliseconds: number
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  mtime_ns TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  props TEXT NOT NULL DEFAULT '{}'
);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  path UNINDEXED,
  title,
  body,
  tokenize = 'unicode61'
);
CREATE TABLE IF NOT EXISTS note_tags (
  path TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (path, tag)
);
CREATE INDEX IF NOT EXISTS note_tags_tag ON note_tags (tag);
CREATE TABLE IF NOT EXISTS note_links (
  path TEXT NOT NULL,
  target TEXT NOT NULL,
  context TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS note_links_target ON note_links (target);
`

export function indexDatabasePath(supportDirectory: string, vaultRoot: string): string {
  return join(supportDirectory, 'indexes', sha256(Buffer.from(vaultRoot)).slice(0, 32), 'index.sqlite')
}

export function syncVaultIndex(databasePath: string, vaultRoot: string): IndexSyncResult {
  const started = Date.now()
  const documents = readVaultDocuments(vaultRoot)
  const db = openIndex(databasePath)
  try {
    const replace = db.transaction(() => {
      db.exec('DROP TABLE IF EXISTS notes_fts')
      db.exec('DROP TABLE IF EXISTS files')
      db.exec('DROP TABLE IF EXISTS note_tags')
      db.exec('DROP TABLE IF EXISTS note_links')
      db.exec(SCHEMA)
      const file = db.prepare('INSERT INTO files (path, title, mtime_ns, size, sha256, props) VALUES (?, ?, ?, ?, ?, ?)')
      const body = db.prepare('INSERT INTO notes_fts (path, title, body) VALUES (?, ?, ?)')
      const tag = db.prepare('INSERT OR IGNORE INTO note_tags (path, tag) VALUES (?, ?)')
      const link = db.prepare('INSERT INTO note_links (path, target, context) VALUES (?, ?, ?)')
      for (const document of documents) {
        file.run(document.path, document.title, document.mtimeNs, document.size, document.sha256, document.props)
        body.run(document.path, document.title, document.body)
        for (const item of document.tags) tag.run(document.path, item)
        for (const item of document.links) link.run(document.path, item.target, item.context)
      }
    })
    replace()
    return { notes: documents.length, milliseconds: Date.now() - started }
  } finally {
    db.close()
  }
}

export function updateVaultIndex(databasePath: string, vaultRoot: string, relativePaths: readonly string[]): void {
  const db = openIndex(databasePath)
  try {
    db.exec(SCHEMA)
    const removeFile = db.prepare('DELETE FROM files WHERE path = ?')
    const removeBody = db.prepare('DELETE FROM notes_fts WHERE path = ?')
    ensureColumn(db, 'files', 'props', "TEXT NOT NULL DEFAULT '{}'")
    const insertFile = db.prepare(
      'INSERT INTO files (path, title, mtime_ns, size, sha256, props) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET title = excluded.title, mtime_ns = excluded.mtime_ns, size = excluded.size, sha256 = excluded.sha256, props = excluded.props',
    )
    const insertBody = db.prepare('INSERT INTO notes_fts (path, title, body) VALUES (?, ?, ?)')
    const removeTags = db.prepare('DELETE FROM note_tags WHERE path = ?')
    const removeLinks = db.prepare('DELETE FROM note_links WHERE path = ?')
    const insertTag = db.prepare('INSERT OR IGNORE INTO note_tags (path, tag) VALUES (?, ?)')
    const insertLink = db.prepare('INSERT INTO note_links (path, target, context) VALUES (?, ?, ?)')
    const write = db.transaction((paths: readonly string[]) => {
      for (const relativePath of paths) {
        removeTags.run(relativePath)
        removeLinks.run(relativePath)
        if (!isIndexablePath(relativePath)) {
          removeBody.run(relativePath)
          removeFile.run(relativePath)
          continue
        }
        const document = readDocument(vaultRoot, relativePath)
        removeBody.run(relativePath)
        if (!document) {
          removeFile.run(relativePath)
          continue
        }
        insertFile.run(document.path, document.title, document.mtimeNs, document.size, document.sha256, document.props)
        insertBody.run(document.path, document.title, document.body)
        for (const item of document.tags) insertTag.run(document.path, item)
        for (const item of document.links) insertLink.run(document.path, item.target, item.context)
      }
    })
    write(relativePaths)
  } finally {
    db.close()
  }
}

export function searchVaultIndex(databasePath: string, query: string, limit = 50): IndexHit[] {
  const match = ftsQuery(query)
  if (!match) return []
  let db
  try {
    db = openIndex(databasePath)
  } catch {
    return []
  }
  try {
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notes_fts'").get()
    if (!table) return []
    const rows = db
      .prepare(
        `SELECT path, title, snippet(notes_fts, 2, '', '', ' … ', 12) AS snippet
         FROM notes_fts WHERE notes_fts MATCH ? ORDER BY bm25(notes_fts) LIMIT ?`,
      )
      .all(match, limit) as Array<{ path: string; title: string; snippet: string }>
    return rows.map((row) => ({ path: row.path, title: row.title, snippet: row.snippet }))
  } catch {
    return []
  } finally {
    db.close()
  }
}

/** Every note with its properties and tags, for a base to filter. */
export function listIndexNotes(databasePath: string): IndexNote[] {
  return withIndex(databasePath, (db) => {
    ensureColumn(db, 'files', 'props', "TEXT NOT NULL DEFAULT '{}'")
    const rows = db.prepare('SELECT path, title, props FROM files ORDER BY path').all() as Array<{ path: string; title: string; props: string }>
    const tagRows = db.prepare('SELECT path, tag FROM note_tags').all() as Array<{ path: string; tag: string }>
    const tags = new Map<string, string[]>()
    for (const row of tagRows) tags.set(row.path, [...(tags.get(row.path) ?? []), row.tag])
    const links = new Map<string, Array<{ target: string; context: string }>>()
    for (const row of db.prepare('SELECT path, target, context FROM note_links').all() as Array<{ path: string; target: string; context: string }>) {
      const list = links.get(row.path)
      if (list) list.push({ target: row.target, context: row.context })
      else links.set(row.path, [{ target: row.target, context: row.context }])
    }
    return rows.map((row) => {
      let properties: Record<string, unknown> = {}
      try {
        const parsed: unknown = JSON.parse(row.props)
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) properties = parsed as Record<string, unknown>
      } catch {
        properties = {}
      }
      return { path: row.path, title: row.title, tags: tags.get(row.path) ?? [], properties, links: links.get(row.path) ?? [] }
    })
  }, [])
}

/** The other names notes give themselves in `aliases` (or `alias`), a list or words between commas. */
export function listIndexAliases(databasePath: string): Array<{ path: string; aliases: string[] }> {
  return withIndex(databasePath, (db) => {
    ensureColumn(db, 'files', 'props', "TEXT NOT NULL DEFAULT '{}'")
    const rows = db.prepare("SELECT path, props FROM files WHERE props LIKE '%\"alias%'").all() as Array<{ path: string; props: string }>
    return rows.flatMap((row) => {
      const aliases = aliasesOf(row.props)
      return aliases.length > 0 ? [{ path: row.path, aliases }] : []
    })
  }, [])
}

export function aliasesOf(props: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(props)
  } catch {
    return []
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
  const found: string[] = []
  for (const [key, value] of Object.entries(parsed)) {
    if (!/^alias(es)?$/i.test(key)) continue
    for (const item of Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value]) {
      if (typeof item !== 'string' && typeof item !== 'number') continue
      const alias = String(item).trim()
      if (alias.length > 0 && !found.includes(alias)) found.push(alias)
    }
  }
  return found.slice(0, 50)
}

function ensureColumn(db: ReturnType<typeof openIndex>, table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  if (!columns.some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
}

/** The note's properties as JSON, for the index: the YAML block parsed, or `{}` when it is absent or broken. */
export function propertiesJson(text: string): string {
  const { properties } = splitProperties(text)
  if (properties.trim().length === 0) return '{}'
  try {
    const parsed: unknown = parseYaml(properties)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return '{}'
    return JSON.stringify(parsed, (_key, value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : value))
  } catch {
    return '{}'
  }
}

/** Every tag in the vault with how many notes carry it, most used first. */
export function listIndexTags(databasePath: string): IndexTag[] {
  return withIndex(databasePath, (db) => {
    const rows = db.prepare('SELECT tag, COUNT(*) AS count FROM note_tags GROUP BY tag ORDER BY count DESC, tag ASC').all() as Array<{ tag: string; count: number }>
    return rows.map((row) => ({ tag: row.tag, count: row.count }))
  }, [])
}

/** The notes that carry a tag, by title. A `tag/` prefix matches the tag and everything nested under it. */
export function pathsWithTag(databasePath: string, tag: string, limit = 200): Array<{ path: string; title: string }> {
  const wanted = tag.trim().replace(/^#/, '').toLowerCase()
  if (wanted.length === 0) return []
  return withIndex(databasePath, (db) => {
    const rows = db
      .prepare('SELECT DISTINCT files.path AS path, files.title AS title FROM note_tags JOIN files ON files.path = note_tags.path WHERE note_tags.tag = ? OR note_tags.tag LIKE ? ORDER BY files.title COLLATE NOCASE LIMIT ?')
      .all(wanted, `${wanted}/%`, limit) as Array<{ path: string; title: string }>
    return rows
  }, [])
}

/** The notes that link to a note, by its path or by its file name alone, with the line each link is on. */
export function indexBacklinks(databasePath: string, notePath: string, limit = 200): IndexBacklink[] {
  const targets = linkTargetsOf(notePath)
  if (targets.length === 0) return []
  return withIndex(databasePath, (db) => {
    const placeholders = targets.map(() => '?').join(', ')
    const rows = db
      .prepare(`SELECT note_links.path AS path, files.title AS title, note_links.context AS context FROM note_links JOIN files ON files.path = note_links.path WHERE note_links.target IN (${placeholders}) AND note_links.path != ? ORDER BY files.title COLLATE NOCASE, note_links.rowid LIMIT ?`)
      .all(...targets, notePath, limit) as IndexBacklink[]
    return rows
  }, [])
}

/** Every note and every link, for the graph; targets are the lowercased link text as stored. */
export function indexGraph(databasePath: string): { notes: Array<{ path: string; title: string }>; links: Array<{ path: string; target: string }> } {
  return withIndex(databasePath, (db) => ({
    notes: db.prepare('SELECT path, title FROM files ORDER BY path').all() as Array<{ path: string; title: string }>,
    links: db.prepare('SELECT path, target FROM note_links').all() as Array<{ path: string; target: string }>,
  }), { notes: [], links: [] })
}

function withIndex<T>(databasePath: string, run: (db: ReturnType<typeof openIndex>) => T, fallback: T): T {
  let db
  try {
    db = openIndex(databasePath)
  } catch {
    return fallback
  }
  try {
    db.exec(SCHEMA)
    return run(db)
  } catch {
    return fallback
  } finally {
    db.close()
  }
}

export function rebuildVaultIndex(databasePath: string, vaultRoot: string): IndexSyncResult {
  rmSync(databasePath, { force: true })
  rmSync(`${databasePath}-wal`, { force: true })
  rmSync(`${databasePath}-shm`, { force: true })
  return syncVaultIndex(databasePath, vaultRoot)
}

export function ftsQuery(input: string): string | null {
  const tokens = input
    .replace(/["*^():]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .slice(0, 8)
  if (tokens.length === 0) return null
  return tokens.map((token) => `"${token.replaceAll('"', '')}"*`).join(' AND ')
}

interface IndexDocument {
  path: string
  title: string
  body: string
  tags: string[]
  links: Array<{ target: string; context: string }>
  props: string
  mtimeNs: string
  size: number
  sha256: string
}

function openIndex(databasePath: string) {
  mkdirSync(dirname(databasePath), { recursive: true })
  const db = openDatabase(databasePath)
  db.pragma('journal_mode = WAL')
  return db
}

function readVaultDocuments(vaultRoot: string): IndexDocument[] {
  const documents: IndexDocument[] = []
  for (const path of listMarkdownPaths(vaultRoot)) {
    const document = readDocument(vaultRoot, path)
    if (document) documents.push(document)
  }
  return documents
}

function readDocument(vaultRoot: string, relativePath: string): IndexDocument | null {
  if (!isIndexablePath(relativePath)) return null
  const absolute = join(vaultRoot, ...relativePath.split('/'))
  try {
    const stat = lstatSync(absolute)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_NOTE_BYTES) return null
  } catch {
    return null
  }
  let read
  try {
    read = readFileRevision(absolute)
  } catch {
    return null
  }
  if (!read) return null
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes.subarray(0, Math.min(read.bytes.length, MAX_NOTE_BYTES)))
  } catch {
    return null
  }
  return {
    path: relativePath,
    title: noteTitle(relativePath, text),
    body: text,
    tags: extractTags(text),
    links: extractLinks(text, relativePath),
    props: propertiesJson(text),
    mtimeNs: read.revision.mtimeNs,
    size: read.revision.size,
    sha256: read.revision.sha256,
  }
}

function isIndexablePath(relativePath: string): boolean {
  if (!relativePath.toLowerCase().endsWith('.md')) return false
  if (relativePath.includes('..') || relativePath.includes('\\') || relativePath.endsWith('.karto-tmp')) return false
  return !relativePath.split('/').some((part) => isSkippedDirectoryName(part) || part === '.karto-tmp')
}

/** The note's own `# Title`, else the file name. A `##` section is not the title of the note: agents leave the title out. */
export function noteTitle(relativePath: string, text: string): string {
  const lines = text.split(/\r?\n/)
  let start = 0
  if ((lines[0] ?? '').trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end > 0) start = end + 1
  }
  for (let index = start; index < lines.length; index += 1) {
    const heading = /^#[ \t]+(.+)$/.exec(lines[index] ?? '')
    if (heading?.[1]) return heading[1].trim()
  }
  const base = relativePath.split('/').pop() ?? relativePath
  return base.replace(/\.md$/i, '')
}
