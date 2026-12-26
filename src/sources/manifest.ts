/**
 * Linked Sources 1 (docs/linked-sources.md): a source app describes its own folder in one manifest, and
 * Karto reads any folder that has one. Karto never writes into a source folder.
 */

export const MANIFEST_FILE = '.linked-source.json'
export const SPEC = 'linked-source/1'

export type SharedType = 'meeting' | 'note' | 'document' | 'message' | 'task' | 'other'
export type ItemType = SharedType | 'hidden'

export interface SourceInfo {
  id: string
  app: string
  name: string
  openItem: string | null
  openProject: string | null
}

export interface ItemSpec {
  type: SharedType
  files: string[]
  id: 'dirname' | 'filename' | { field: string }
  fields: Partial<Record<'title' | 'date' | 'duration_sec' | 'project' | 'company' | 'people' | 'emails', string>>
  summary: Array<{ json: string; pointer: string } | { heading: string }>
  actions: { json: string; pointer: string } | null
  text: { afterHeading: string } | null
  busyIfExists: string | null
  typeRules: Array<{ if: Record<string, string>; type: ItemType }>
}

export interface SourceProject {
  id: string
  key: string
  name: string
  parent: string | null
  aliases: string[]
  system: boolean
}

export interface SourceManifest {
  source: SourceInfo
  items: ItemSpec[]
  /** Null when the source has no registry: the project key then serves as its id. */
  projects: SourceProject[] | null
  moving: boolean
}

/**
 * Daisy as it writes files today (session-format.md), for libraries with no manifest of their own.
 * The source id is not here: Karto gives a built-in source an id the first time it sees the folder.
 */
export function daisyProfile(): Omit<SourceManifest, 'source'> & { source: Omit<SourceInfo, 'id'> } {
  return {
    source: { app: 'io.mydaisy.Daisy', name: 'Daisy', openItem: null, openProject: null },
    items: [{
      type: 'meeting',
      files: ['Sessions/*/transcript.md', 'Projects/**/transcript.md'],
      id: 'dirname',
      fields: { title: 'title', date: 'started', duration_sec: 'duration_sec', project: 'daisy_folder', company: 'daisy_tag', people: 'daisy_event_attendees', emails: 'daisy_event_emails' },
      summary: [{ json: 'summary.json', pointer: '/summary' }, { heading: '## Summary' }],
      actions: { json: 'summary.json', pointer: '/actionItems' },
      text: { afterHeading: '## Transcript' },
      busyIfExists: '.recording',
      typeRules: [
        { if: { daisy_demo: 'true' }, type: 'hidden' },
        { if: { daisy_screenshot_note: 'true' }, type: 'note' },
        { if: { daisy_kind: 'note' }, type: 'note' },
        { if: { daisy_kind: 'rehearsal' }, type: 'hidden' },
        { if: { daisy_kind: 'recording' }, type: 'meeting' },
        { if: { daisy_folder: 'notes' }, type: 'note' },
      ],
    }],
    projects: null,
    moving: false,
  }
}

const SHARED_TYPES: readonly string[] = ['meeting', 'note', 'document', 'message', 'task', 'other']

/** Reads a manifest leniently: unknown keys are ignored, a missing required part makes it unusable. */
export function parseManifest(value: unknown): SourceManifest | null {
  if (!isRecord(value) || value.spec !== SPEC || !isRecord(value.source)) return null
  const source = value.source
  if (typeof source.id !== 'string' || source.id.trim().length === 0 || typeof source.name !== 'string') return null
  if (!Array.isArray(value.items)) return null
  const items = value.items.flatMap((entry) => {
    const item = parseItemSpec(entry)
    return item ? [item] : []
  })
  if (items.length === 0) return null
  const projects = Array.isArray(value.projects)
    ? value.projects.flatMap((entry) => {
        if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.key !== 'string') return []
        return [{
          id: entry.id,
          key: entry.key,
          name: typeof entry.name === 'string' ? entry.name : entry.key,
          parent: typeof entry.parent === 'string' ? entry.parent : null,
          aliases: Array.isArray(entry.aliases) ? entry.aliases.filter((alias): alias is string => typeof alias === 'string') : [],
          system: entry.system === true,
        }]
      })
    : null
  return {
    source: {
      id: source.id.trim(),
      app: typeof source.app === 'string' ? source.app : source.name,
      name: source.name,
      openItem: safeTemplate(source.open_item),
      openProject: safeTemplate(source.open_project),
    },
    items,
    projects,
    moving: isRecord(value.state) && value.state.moving === true,
  }
}

function parseItemSpec(value: unknown): ItemSpec | null {
  if (!isRecord(value) || !Array.isArray(value.files)) return null
  const files = value.files.filter((file): file is string => typeof file === 'string' && file.length > 0 && !file.startsWith('/') && !file.split('/').includes('..'))
  if (files.length === 0) return null
  const type = typeof value.type === 'string' && SHARED_TYPES.includes(value.type) ? value.type as SharedType : 'other'
  let id: ItemSpec['id'] = 'dirname'
  if (value.id === 'filename') id = 'filename'
  else if (typeof value.id === 'string' && value.id.startsWith('field:')) id = { field: value.id.slice('field:'.length) }
  const fields: ItemSpec['fields'] = {}
  if (isRecord(value.fields)) {
    for (const key of ['title', 'date', 'duration_sec', 'project', 'company', 'people', 'emails'] as const) {
      if (typeof value.fields[key] === 'string') fields[key] = value.fields[key] as string
    }
  }
  const summary: ItemSpec['summary'] = []
  if (Array.isArray(value.summary)) {
    for (const entry of value.summary) {
      if (isRecord(entry) && typeof entry.json === 'string' && typeof entry.pointer === 'string') summary.push({ json: entry.json, pointer: entry.pointer })
      else if (isRecord(entry) && typeof entry.heading === 'string') summary.push({ heading: entry.heading })
    }
  }
  const typeRules = Array.isArray(value.type_rules)
    ? value.type_rules.flatMap((rule) => {
        if (!isRecord(rule) || !isRecord(rule.if) || typeof rule.type !== 'string') return []
        if (rule.type !== 'hidden' && !SHARED_TYPES.includes(rule.type)) return []
        const condition = Object.fromEntries(Object.entries(rule.if).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        return [{ if: condition, type: rule.type as ItemType }]
      })
    : []
  return {
    type,
    files,
    id,
    fields,
    summary,
    actions: isRecord(value.actions) && typeof value.actions.json === 'string' && typeof value.actions.pointer === 'string' ? { json: value.actions.json, pointer: value.actions.pointer } : null,
    text: isRecord(value.text) && typeof value.text.after_heading === 'string' ? { afterHeading: value.text.after_heading } : null,
    busyIfExists: typeof value.busy_if_exists === 'string' && !value.busy_if_exists.includes('/') ? value.busy_if_exists : null,
    typeRules,
  }
}

/** URL templates open in another app; only custom schemes and https, with one {id} slot. */
function safeTemplate(value: unknown): string | null {
  if (typeof value !== 'string' || !value.includes('{id}')) return null
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1]?.toLowerCase()
  if (!scheme || ['javascript', 'file', 'data', 'http', 'vbscript'].includes(scheme)) return null
  return value
}

/** Applies the first matching rule; no match keeps the spec's own type. */
export function classify(spec: ItemSpec, fields: Readonly<Record<string, string>>): ItemType {
  for (const rule of spec.typeRules) {
    if (Object.entries(rule.if).every(([key, expected]) => (fields[key] ?? '').trim().toLowerCase() === expected.toLowerCase())) return rule.type
  }
  return spec.type
}

/** Matches a '/'-separated relative path against a pattern with `*` (one segment) and `**` (any depth, at least one). */
export function matchesPattern(pattern: string, path: string): boolean {
  const pat = pattern.split('/')
  const parts = path.split('/')
  const walk = (i: number, j: number): boolean => {
    if (i === pat.length) return j === parts.length
    const segment = pat[i]!
    if (segment === '**') {
      for (let k = j + 1; k <= parts.length - (pat.length - i - 1); k += 1) if (walk(i + 1, k)) return true
      return false
    }
    if (j >= parts.length || !segmentMatches(segment, parts[j]!)) return false
    return walk(i + 1, j + 1)
  }
  return walk(0, 0)
}

function segmentMatches(pattern: string, name: string): boolean {
  if (pattern === '*') return !name.startsWith('.')
  if (!pattern.includes('*')) return pattern === name
  const expression = new RegExp(`^${pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
  return expression.test(name)
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
