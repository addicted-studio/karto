/** A screen of the app: what the main area shows, and what a tab remembers. */
export type Selection =
  | { kind: 'home' }
  | { kind: 'inbox' }
  | { kind: 'board'; boardId: string }
  | { kind: 'reviews' }
  | { kind: 'agents' }
  | { kind: 'meetings'; sourceId?: string; meetingId?: string }
  | { kind: 'task'; taskId: string; boardId: string | null; origin: 'board' | 'inbox' | 'file' | 'reviews' }
  | { kind: 'helper'; helperId: string }
  | { kind: 'settings' }
  | { kind: 'note'; relativePath: string; heading?: string | null }
  | { kind: 'folder'; relativePath: string }
  | { kind: 'base'; relativePath: string; view?: string | null }
  | { kind: 'graph'; focus?: string | null }
  | { kind: 'canvas'; relativePath: string }
  | { kind: 'pdf'; relativePath: string; page?: number | null }
  /** A page someone else shared, by its link's id. */
  | { kind: 'shared'; id: string; title: string }
  | { kind: 'today' }

/** Two screens are the same place: one entry in Back and Forward. */
export function sameSelection(a: Selection, b: Selection): boolean {
  if (a.kind !== b.kind) return false
  const key = (selection: Selection): string => JSON.stringify({ ...selection, heading: undefined, ...(selection.kind === 'pdf' ? { page: undefined } : {}), ...(selection.kind === 'shared' ? { title: undefined } : {}) })
  return key(a) === key(b)
}

/** The file or folder a screen shows, when it shows one. */
export function selectionPath(selection: Selection): string | null {
  return 'relativePath' in selection ? selection.relativePath : null
}
