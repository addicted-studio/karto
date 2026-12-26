export const CONNECTION_KINDS = ['codex', 'claude', 'grok'] as const

/** How many runs one helper may have going at once. The app has its own ceiling on top. */
export const HELPER_PARALLEL_MAX = 3

export type ConnectionKind = (typeof CONNECTION_KINDS)[number]

export interface ObservedCapabilities {
  start: boolean
  resume: boolean
  interrupt: boolean
  approvals: boolean
  liveEvents: boolean
  subagentTree: boolean
  plan: boolean
  resultDelivery: boolean
}

/**
 * A Grok helper is one existing Grok Bot, not the Grok model. Karto keeps its name and, when the user has
 * it, a link to its chat. The routine's webhook address and key are secrets kept on this Mac only.
 */
export interface GrokBinding {
  botName: string
  chatUrl: string | null
}

/**
 * A zone is what an outside agent may touch through Karto's MCP server: some folders of the vault and,
 * through task tools, the tasks of the helper's projects. The mode says what it may do there:
 * - read: search and read only;
 * - propose: also change and add notes, as far as each project's right allows, and move its own tasks between statuses;
 * - propose_and_log: also append to a project journal.
 * No mode writes an arbitrary note directly.
 */
export type ZoneMode = 'read' | 'propose' | 'propose_and_log'

export const ZONE_MODES: readonly ZoneMode[] = ['read', 'propose', 'propose_and_log']

/** The one zone entry that means every folder and note, those made later included. An older Karto reads it as no folder at all. */
export const WHOLE_FOLDER = '.'

export function seesWholeFolder(folders: readonly string[]): boolean {
  return folders.some((folder) => folder.trim() === WHOLE_FOLDER)
}

/** The zone's folders in plain words, for the screen and for the agent. */
export function zoneFoldersLabel(folders: readonly string[], none = 'no folders yet'): string {
  if (seesWholeFolder(folders)) return 'the whole folder'
  return folders.length > 0 ? folders.join(', ') : none
}

export const ZONE_MODE_LABEL: Record<ZoneMode, string> = {
  read: 'read only',
  propose: 'read and change notes',
  propose_and_log: 'read, change notes, and log to journals',
}

export interface HelperZone {
  folders: string[]
  mode: ZoneMode
  /** Meetings from linked sources (Daisy) of the helper's projects. Sensitive, so off until the user turns it on. */
  meetings: boolean
}

export function defaultZone(): HelperZone {
  return { folders: [], mode: 'propose', meetings: false }
}

export function isZoneMode(value: unknown): value is ZoneMode {
  return value === 'read' || value === 'propose' || value === 'propose_and_log'
}

export interface HelperRecord {
  id: string
  name: string
  role: string
  connection: ConnectionKind
  projectIds: string[]
  workingFolder: string | null
  instructions: string
  model: string | null
  /** 1 to HELPER_PARALLEL_MAX. Further tasks for this helper wait in the queue. */
  parallelLimit: number
  /** Queue tasks assigned to this helper without a Start click. Off unless the user turns it on. */
  autoPickup: boolean
  /** Set for Grok helpers only. */
  grok: GrokBinding | null
  /** What an outside agent connected as this helper may touch. Projects are `projectIds`. */
  zone: HelperZone
  createdAt: string
  updatedAt: string
  observed: ObservedCapabilities | null
}

export interface HelperInput {
  name: string
  role: string
  connection: ConnectionKind
  projectIds: string[]
  workingFolder: string | null
  instructions: string
  model: string | null
  parallelLimit: number
  autoPickup: boolean
  grok: GrokBinding | null
  /** Left out, a new helper gets the default zone and an edited one keeps its own. */
  zone?: HelperZone
}

export function clampParallelLimit(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 1
  return Math.min(HELPER_PARALLEL_MAX, Math.max(1, number))
}

export function isConnectionKind(value: unknown): value is ConnectionKind {
  return value === 'codex' || value === 'claude' || value === 'grok'
}

export function connectionLabel(kind: ConnectionKind): string {
  if (kind === 'codex') return 'Codex'
  if (kind === 'claude') return 'Claude'
  return 'Grok'
}

export function emptyObserved(): ObservedCapabilities {
  return {
    start: false,
    resume: false,
    interrupt: false,
    approvals: false,
    liveEvents: false,
    subagentTree: false,
    plan: false,
    resultDelivery: false,
  }
}
