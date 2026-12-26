/**
 * A content plan, as in Notion: a folder of pages, one per post or idea, with a few properties each, and a
 * Base beside the folder that lays them out as a board by status, a calendar by date, ideas and a table.
 * Both are plain files the user may change; Karto only makes them when they are missing.
 */

export const POST_STATUSES = ['idea', 'planned', 'draft', 'approved', 'posted'] as const

export interface ContentPlanFiles {
  /** The folder the post pages live in. */
  folder: string
  /** The `.base` beside that folder. */
  basePath: string
  baseText: string
}

/** The plan's files for a name in a parent folder: `<parent>/<name>/` and `<parent>/<name>.base`. */
export function contentPlanFiles(parent: string, name: string): ContentPlanFiles {
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim() || 'Content plan'
  const base = parent.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  const folder = base.length > 0 ? `${base}/${clean}` : clean
  return { folder, basePath: `${folder}.base`, baseText: contentPlanBase(folder) }
}

export function contentPlanBase(folder: string): string {
  const inFolder = JSON.stringify(folder)
  return `filters:
  and:
    - file.inFolder(${inFolder})
    - file.ext == "md"
properties:
  file.name:
    displayName: Post
  status:
    displayName: Status
  date:
    displayName: Date
  platforms:
    displayName: Platforms
  format:
    displayName: Format
views:
  - type: kanban
    name: Plan
    groupBy:
      property: status
      direction: ASC
    columns: [${POST_STATUSES.join(', ')}]
    order:
      - file.name
      - date
      - platforms
      - format
  - type: calendar
    name: Calendar
    dateProperty: date
    calendarMode: month
    order:
      - file.name
      - status
      - platforms
  - type: table
    name: Ideas
    filters: status == "idea"
    order:
      - file.name
      - platforms
      - format
  - type: table
    name: All
    order:
      - file.name
      - status
      - date
      - platforms
      - format
    sort:
      - property: date
        direction: ASC
`
}

/** The folder a base's pages live in, when its filters name exactly one: where a new page of the base goes. */
export function baseFolderOf(filters: unknown): string | null {
  const found: string[] = []
  const walk = (value: unknown): void => {
    if (!value) return
    if (typeof value === 'object' && value !== null && 'kind' in value) {
      const filter = value as { kind: string; text?: string; items?: unknown[]; item?: unknown }
      if (filter.kind === 'expr' && typeof filter.text === 'string') {
        const match = /^\s*(?:file\.inFolder\(\s*["']([^"']+)["']\s*\)|file\.folder\s*==\s*["']([^"']+)["'])\s*$/.exec(filter.text)
        if (match) found.push((match[1] ?? match[2])!)
      } else if (filter.kind === 'and') for (const item of filter.items ?? []) walk(item)
    }
  }
  walk(filters)
  return found.length === 1 ? found[0]! : null
}

/**
 * A Base for a folder of pages that already exist, read from their properties: the content plan's own
 * views when the pages carry its statuses, otherwise a board by status (or stage), a calendar by the
 * first date property and a table of the properties most pages have.
 */
export function folderBase(folder: string, pages: ReadonlyArray<Record<string, unknown>>): string {
  const counts = new Map<string, number>()
  for (const page of pages) {
    for (const [key, value] of Object.entries(page)) {
      if (HIDDEN_KEYS.has(key) || value === null || value === undefined || value === '') continue
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  const statuses = new Set(pages.map((page) => page.status).filter((value): value is string => typeof value === 'string' && value.length > 0))
  const known = new Set<string>(POST_STATUSES)
  if (statuses.size > 0 && [...statuses].every((value) => known.has(value))) return contentPlanBase(folder)

  const keys = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key)
  const group = ['status', 'stage', 'state'].find((key) => counts.has(key)) ?? null
  const date = keys.find((key) => /date|day|due|deadline|when/i.test(key))
    ?? keys.find((key) => pages.some((page) => typeof page[key] === 'string' && /^\d{4}-\d{2}-\d{2}/.test(page[key] as string)))
    ?? null
  const shown = keys.slice(0, 5)
  const list = (items: string[], indent: string): string => items.map((item) => `${indent}- ${yamlKey(item)}`).join('\n')
  const views: string[] = []
  if (group) {
    views.push(`  - type: kanban
    name: Board
    groupBy:
      property: ${yamlKey(group)}
      direction: ASC
    order:
${list(['file.name', ...shown.filter((key) => key !== group).slice(0, 3)], '      ')}`)
  }
  if (date) {
    views.push(`  - type: calendar
    name: Calendar
    dateProperty: ${yamlKey(date)}
    calendarMode: month
    order:
${list(['file.name', ...shown.filter((key) => key !== date).slice(0, 2)], '      ')}`)
  }
  views.push(`  - type: table
    name: All
    order:
${list(['file.name', ...shown], '      ')}`)
  return `filters:
  and:
    - file.inFolder(${JSON.stringify(folder)})
    - file.ext == "md"
views:
${views.join('\n')}
`
}

/** A page's own keys that are not properties to show. */
const HIDDEN_KEYS = new Set(['pages', 'karto', 'flow', 'tags', 'aliases', 'cssclasses'])

function yamlKey(key: string): string {
  return /^[\p{L}\p{N}_.-]+$/u.test(key) ? key : JSON.stringify(key)
}
