/** Where a dragged row lands: above or below the row it was dropped on. */
export type DropEdge = 'top' | 'bottom'

export interface PlaceTarget {
  target: string
  edge: DropEdge
}

/** The list with one item put above or below another; the same list when either is not in it. */
export function placed<T>(items: readonly T[], keyOf: (item: T) => string, key: string, at: PlaceTarget): T[] {
  const item = items.find((entry) => keyOf(entry) === key)
  if (!item || key === at.target) return [...items]
  const rest = items.filter((entry) => entry !== item)
  const index = rest.findIndex((entry) => keyOf(entry) === at.target)
  if (index < 0) return [...items]
  rest.splice(at.edge === 'bottom' ? index + 1 : index, 0, item)
  return rest
}

export function parsePlace(value: unknown): PlaceTarget | null {
  const record = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  if (typeof record.target !== 'string' || (record.edge !== 'top' && record.edge !== 'bottom')) return null
  return { target: record.target, edge: record.edge }
}

/** Where a path is after the moves; itself when it is under none of them. */
export function mapPath(moved: ReadonlyArray<readonly [string, string]>, path: string): string {
  const lower = (value: string): string => value.normalize('NFC').toLowerCase()
  const wanted = lower(path)
  for (const [from, to] of moved) {
    if (wanted === lower(from)) return to
    if (wanted.startsWith(`${lower(from)}/`)) return `${to}${path.normalize('NFC').slice(from.normalize('NFC').length)}`
  }
  return path
}

/** A list of the sidebar: the projects, the pages inside a page, or a folder's own rows. */
export type SidebarList =
  | { kind: 'projects' }
  | { kind: 'pages'; projectId: string; /** The page they lie in, by its note path. */ parent: string; folder: string }
  | { kind: 'folder'; folder: string }

/** A row being dragged: `id` is what its list knows it by, `path` what moves when it goes to another list. */
export interface SidebarRow {
  list: SidebarList
  id: string
  path: string
  kind: 'project' | 'page' | 'directory' | 'note' | 'file'
}

/** Where it lands: beside a row of a list, or, with no `at`, inside what the list belongs to. */
export interface SidebarDrop {
  list: SidebarList
  at: PlaceTarget | null
}

export function sameList(a: SidebarList, b: SidebarList): boolean {
  if (a.kind === 'projects' || b.kind === 'projects') return a.kind === b.kind
  if (a.kind === 'pages' && b.kind === 'pages') return a.parent === b.parent
  return a.kind === b.kind && a.folder === b.folder
}
