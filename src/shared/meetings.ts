/** What the window shows of items from linked sources such as Daisy (docs/linked-sources.md). */

export interface SourceView {
  id: string
  name: string
  path: string
  /** "manifest" when the source app describes its folder; "builtin" when Karto reads it by profile. */
  profile: 'manifest' | 'builtin'
  moving: boolean
  meetings: number
  notes: number
  busy: number
  unavailable: number
}

export interface MeetingView {
  sourceId: string
  sourceName: string
  id: string
  type: 'meeting' | 'note' | 'document' | 'message' | 'task' | 'other'
  title: string
  date: string | null
  durationSec: number | null
  summary: string | null
  actions: string[]
  path: string
  busy: boolean
  unavailable: boolean
  sourceProject: string | null
  company: string | null
  flowProjectId: string | null
  linkedBy: 'project' | 'company' | 'override' | null
  openUrl: string | null
}

export interface SourceSuggestion {
  sourceId: string
  sourceName: string
  project: string | null
  company: string | null
  label: string
  count: number
  flowProjectId: string
  flowProjectName: string
}

export interface SourceLinkView {
  id: string
  sourceId: string
  sourceName: string
  label: string
  by: 'project' | 'company'
  flowProjectId: string
  flowProjectName: string
}

/**
 * A source project renamed under a link, in a source with no registry of its own. "moved": Karto followed
 * the rename and says so. "ask": the old project's meetings split across several new keys; the user picks.
 */
export interface SourceRename {
  sourceId: string
  sourceName: string
  linkId: string
  from: string
  fromLabel: string
  to: string | null
  toLabel: string | null
  candidates: Array<{ key: string; label: string; count: number }>
  flowProjectId: string
  flowProjectName: string
  status: 'moved' | 'ask'
}

export interface MeetingsSnapshot {
  sources: SourceView[]
  meetings: MeetingView[]
  suggestions: SourceSuggestion[]
  links: SourceLinkView[]
  renames: SourceRename[]
}
