import { existsSync, lstatSync, openSync, readFileSync, readSync, closeSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { listValue, readFrontmatter, sectionText, textAfter } from './frontmatter'
import { classify, daisyProfile, matchesPattern, MANIFEST_FILE, parseManifest, type ItemSpec, type SharedType, type SourceManifest } from './manifest'

/** Everything here only reads. A source folder is never written to, and its mtimes never change. */

export interface FoundSource {
  /** Vault-relative folder of the source. */
  path: string
  /** The source's own manifest, or null for a folder Karto recognises by a built-in profile. */
  manifest: SourceManifest | null
  builtin: 'daisy' | null
}

export interface SourceItem {
  id: string
  type: SharedType
  title: string
  date: string | null
  durationSec: number | null
  projectKey: string | null
  company: string | null
  people: string[]
  emails: string[]
  /** Vault-relative path of the item's file. */
  path: string
  /** Being written by the source app: shown, not indexed. */
  busy: boolean
  /** In iCloud and not downloaded: present, not deleted. */
  unavailable: boolean
  summary: string | null
  actions: string[]
  /** A note the person spoke (Daisy: a `note` with audio and a transcript), as opposed to a screenshot, text or document note. */
  voice: boolean
}

/**
 * A voice note, as Daisy describes it (DaisyCore `VoiceNoteRecognition`): the
 * Mac writes `daisy_voice_note: true` beside `daisy_kind: note`; older notes are a `note` (or, before the key
 * existed, a session in `notes`) with a length, no system audio, a transcript, no screenshot, text, document or
 * in-meeting marker, and no origin other than the Mac. A phone never makes one.
 */
export function isVoiceNote(fields: Readonly<Record<string, string>>, hasTranscript = true): boolean {
  const value = (key: string): string => (fields[key] ?? '').trim().toLowerCase()
  const kind = value('daisy_kind')
  const legacyNote = kind === '' && value('daisy_folder') === 'notes'
  if (kind !== 'note' && !legacyNote) return false
  if (value('daisy_voice_note') === 'true') return true
  if (['daisy_screenshot_note', 'daisy_text_note', 'daisy_document_note'].some((key) => value(key) === 'true')) return false
  if (value('daisy_source_meeting') !== '') return false
  const origin = value('daisy_origin')
  if (origin !== '' && origin !== 'mac') return false
  const system = value('daisy_system_audio_status')
  if (system !== '' && system !== 'off') return false
  const duration = Number(fields.duration_sec ?? '')
  return Number.isFinite(duration) && duration > 0 && hasTranscript
}

const SKIP = new Set(['.karto', '.flow', '.git', 'node_modules', '.obsidian', '.trash', '.Trash'])
const READ_LIMIT = 256 * 1024
const MAX_DEPTH = 6

/** Finds source folders up to three levels down. A folder inside a source is not searched again. */
export function findSources(vaultRoot: string): FoundSource[] {
  const found: FoundSource[] = []
  const visit = (relative: string, depth: number): void => {
    const absolute = relative ? join(vaultRoot, relative) : vaultRoot
    let names: string[]
    try {
      names = readdirSync(absolute)
    } catch {
      return
    }
    if (relative && names.includes(MANIFEST_FILE)) {
      const manifest = readManifest(join(absolute, MANIFEST_FILE))
      if (manifest) {
        found.push({ path: relative, manifest, builtin: null })
        return
      }
    }
    if (relative && basename(relative).toLowerCase() === 'daisy' && names.some((name) => name === 'Sessions' || name === 'Projects')) {
      found.push({ path: relative, manifest: null, builtin: 'daisy' })
      return
    }
    if (depth >= 3) return
    for (const name of names) {
      if (name.startsWith('.') || SKIP.has(name)) continue
      const child = relative ? `${relative}/${name}` : name
      if (isDirectory(join(vaultRoot, child))) visit(child, depth + 1)
    }
  }
  visit('', 0)
  return found
}

function readManifest(file: string): SourceManifest | null {
  try {
    return parseManifest(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return null
  }
}

/** The manifest a source is read with: its own, else the built-in profile with the id Karto gave it. */
export function effectiveManifest(found: FoundSource, builtinId: string): SourceManifest {
  if (found.manifest) return found.manifest
  const profile = daisyProfile()
  return { ...profile, source: { ...profile.source, id: builtinId } }
}

export function scanItems(vaultRoot: string, sourcePath: string, manifest: SourceManifest): SourceItem[] {
  const root = join(vaultRoot, sourcePath)
  const items: SourceItem[] = []
  const seen = new Set<string>()
  for (const spec of manifest.items) {
    for (const file of matchingFiles(root, spec)) {
      const item = readItem(root, sourcePath, file.relative, file.unavailable, spec)
      if (!item || seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    }
  }
  return items.sort((left, right) => (right.date ?? '').localeCompare(left.date ?? '') || right.id.localeCompare(left.id))
}

/** Files under the source root that match the spec, plus iCloud placeholders of files that would. */
function matchingFiles(root: string, spec: ItemSpec): Array<{ relative: string; unavailable: boolean }> {
  const out: Array<{ relative: string; unavailable: boolean }> = []
  const walk = (relative: string, depth: number): void => {
    let names: string[]
    try {
      names = readdirSync(relative ? join(root, relative) : root)
    } catch {
      return
    }
    for (const name of names) {
      const child = relative ? `${relative}/${name}` : name
      const placeholder = /^\.(.+)\.icloud$/.exec(name)
      if (placeholder) {
        const real = relative ? `${relative}/${placeholder[1]}` : placeholder[1]!
        if (!names.includes(placeholder[1]!) && spec.files.some((pattern) => matchesPattern(pattern, real))) out.push({ relative: real, unavailable: true })
        continue
      }
      if (name.startsWith('.')) continue
      let stat
      try {
        stat = lstatSync(join(root, child))
      } catch {
        continue
      }
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) {
        if (depth < MAX_DEPTH) walk(child, depth + 1)
      } else if (stat.isFile() && spec.files.some((pattern) => matchesPattern(pattern, child))) {
        out.push({ relative: child, unavailable: false })
      }
    }
  }
  walk('', 0)
  return out
}

function readItem(root: string, sourcePath: string, relative: string, unavailable: boolean, spec: ItemSpec): SourceItem | null {
  const absolute = join(root, relative)
  const folder = dirname(absolute)
  const head = unavailable ? '' : readHead(absolute)
  if (head === null) return null
  const fields = readFrontmatter(head)
  let id: string
  if (spec.id === 'dirname') id = basename(dirname(relative))
  else if (spec.id === 'filename') id = basename(relative).replace(/\.[^.]+$/, '')
  else id = fields[spec.id.field] ?? ''
  if (!id || id === '.') return null
  const type = unavailable ? spec.type : classify(spec, fields)
  if (type === 'hidden') return null
  const field = (name: keyof ItemSpec['fields']): string | undefined => {
    const key = spec.fields[name]
    const value = key ? fields[key] : undefined
    return value && value.length > 0 ? value : undefined
  }
  const duration = Number(field('duration_sec'))
  return {
    id,
    type,
    title: field('title') ?? id,
    date: field('date') ?? null,
    durationSec: Number.isFinite(duration) && duration >= 0 ? Math.trunc(duration) : null,
    projectKey: field('project') ?? null,
    company: field('company') ?? null,
    people: listValue(field('people')),
    emails: listValue(field('emails')),
    path: `${sourcePath}/${relative}`,
    busy: spec.busyIfExists !== null && existsSync(join(folder, spec.busyIfExists)),
    unavailable,
    summary: unavailable ? null : summaryOf(folder, head, spec),
    actions: unavailable ? [] : actionsOf(folder, spec),
    voice: type === 'note' && !unavailable && isVoiceNote(fields, /^## Transcript\s*$/m.test(head)),
  }
}

function summaryOf(folder: string, head: string, spec: ItemSpec): string | null {
  for (const source of spec.summary) {
    if ('json' in source) {
      const value = jsonAt(join(folder, source.json), source.pointer)
      if (typeof value === 'string' && value.trim().length > 0) return value.trim()
    } else {
      const section = sectionText(head, source.heading)
      if (section) return section
    }
  }
  return null
}

function actionsOf(folder: string, spec: ItemSpec): string[] {
  if (!spec.actions) return []
  const value = jsonAt(join(folder, spec.actions.json), spec.actions.pointer)
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, 50) : []
}

/** The item's full text after the spec's heading, for reading in Karto and for agents with meeting access. */
export function itemText(vaultRoot: string, item: SourceItem, manifest: SourceManifest): string | null {
  if (item.unavailable) return null
  const spec = manifest.items[0]
  let text: string
  try {
    const stat = lstatSync(join(vaultRoot, item.path))
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null
    text = readFileSync(join(vaultRoot, item.path), 'utf8')
  } catch {
    return null
  }
  return spec?.text ? textAfter(text, spec.text.afterHeading) : text
}

function jsonAt(file: string, pointer: string): unknown {
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return undefined
    let value: unknown = JSON.parse(readFileSync(file, 'utf8'))
    for (const part of pointer.split('/').slice(1)) {
      if (typeof value !== 'object' || value === null) return undefined
      value = (value as Record<string, unknown>)[part.replace(/~1/g, '/').replace(/~0/g, '~')]
    }
    return value
  } catch {
    return undefined
  }
}

function readHead(file: string): string | null {
  try {
    const descriptor = openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(READ_LIMIT)
      const read = readSync(descriptor, buffer, 0, READ_LIMIT, 0)
      return buffer.subarray(0, read).toString('utf8')
    } finally {
      closeSync(descriptor)
    }
  } catch {
    return null
  }
}

function isDirectory(path: string): boolean {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}
