import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ensureVault } from '../domain/flow-store'
import { readFileRevision } from '../domain/revision'
import { writeAtomic } from '../domain/write-service'

/**
 * Karto's side of every link to a source, in the vault next to Karto's other data: .karto/links.json.
 * Links name things by id — the source's id, a project's id, an item's id — never by path or name,
 * so a source moving its files or renaming a project does not break them.
 */

export interface RegisteredSource {
  id: string
  path: string
  app: string
  /** "manifest" when the source wrote its own; "builtin:daisy" when Karto reads it by profile. */
  profile: string
  /**
   * For a source without a registry only: the item ids last seen under each project key. When a key
   * vanishes and its items turn up under one new key, the source renamed the project and the link follows.
   */
  projectItems: Record<string, string[]>
  /**
   * For a source with a registry: each project id's key, as last seen. A source may replace a project's
   * id once (Daisy: two devices that gave one project different ids keep the earlier), and the key finds it.
   */
  projectKeys: Record<string, string>
}

/** A rename Karto followed on its own, kept until the user has seen it; or one the user chose to keep as is. */
export interface RenameRecord {
  sourceId: string
  from: string
  to: string | null
  status: 'moved' | 'kept'
}

export interface ProjectLink {
  id: string
  sourceId: string
  /** A source project id, or null when the link is by company. */
  project: string | null
  company: string | null
  flowProjectId: string
  confirmedAt: string
}

export interface ItemOverride {
  sourceId: string
  itemId: string
  /** Null takes the item out of any Karto project. */
  flowProjectId: string | null
}

export interface Dismissal {
  sourceId: string
  project: string | null
  company: string | null
  flowProjectId: string
}

export interface LinksFile {
  sources: RegisteredSource[]
  links: ProjectLink[]
  overrides: ItemOverride[]
  dismissed: Dismissal[]
  renames: RenameRecord[]
}

export function linksPath(vaultRoot: string): string {
  return join(vaultRoot, '.karto', 'links.json')
}

export function emptyLinks(): LinksFile {
  return { sources: [], links: [], overrides: [], dismissed: [], renames: [] }
}

export function readLinks(vaultRoot: string): LinksFile {
  const current = readFileRevision(linksPath(vaultRoot))
  if (!current) return emptyLinks()
  try {
    const value = JSON.parse(current.bytes.toString('utf8')) as Record<string, unknown>
    if (value.schema !== 1) return emptyLinks()
    const array = (key: string): Array<Record<string, unknown>> => (Array.isArray(value[key]) ? value[key] as Array<Record<string, unknown>> : [])
    const text = (input: unknown): string | null => (typeof input === 'string' && input.length > 0 ? input : null)
    return {
      sources: array('sources').flatMap((entry) => (text(entry.id) && typeof entry.path === 'string' ? [{ id: entry.id as string, path: entry.path, app: text(entry.app) ?? 'Source', profile: text(entry.profile) ?? 'manifest', projectItems: idsByKey(entry.project_items), projectKeys: stringMap(entry.project_keys) }] : [])),
      links: array('project_links').flatMap((entry) => (text(entry.id) && text(entry.source_id) && text(entry.flow_project_id) && (text(entry.project) || text(entry.company))
        ? [{ id: entry.id as string, sourceId: entry.source_id as string, project: text(entry.project), company: text(entry.company), flowProjectId: entry.flow_project_id as string, confirmedAt: text(entry.confirmed_at) ?? '' }]
        : [])),
      overrides: array('item_overrides').flatMap((entry) => (text(entry.source_id) && text(entry.item_id)
        ? [{ sourceId: entry.source_id as string, itemId: entry.item_id as string, flowProjectId: text(entry.flow_project_id) }]
        : [])),
      dismissed: array('dismissed').flatMap((entry) => (text(entry.source_id) && text(entry.flow_project_id)
        ? [{ sourceId: entry.source_id as string, project: text(entry.project), company: text(entry.company), flowProjectId: entry.flow_project_id as string }]
        : [])),
      renames: array('renames').flatMap((entry) => (text(entry.source_id) && text(entry.from) && (entry.status === 'moved' || entry.status === 'kept')
        ? [{ sourceId: entry.source_id as string, from: entry.from as string, to: text(entry.to), status: entry.status }]
        : [])),
    }
  } catch {
    return emptyLinks()
  }
}

function stringMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

function idsByKey(value: unknown): Record<string, string[]> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: Record<string, string[]> = {}
  for (const [key, ids] of Object.entries(value as Record<string, unknown>)) {
    if (Array.isArray(ids)) out[key] = ids.filter((id): id is string => typeof id === 'string')
  }
  return out
}

export function writeLinks(vaultRoot: string, supportDirectory: string, links: LinksFile): { ok: true } | { ok: false; message: string } {
  const vault = ensureVault(vaultRoot, supportDirectory)
  if (!vault.ok) return { ok: false, message: vault.message }
  const body = {
    schema: 1,
    sources: links.sources.map((source) => ({ id: source.id, path: source.path, app: source.app, profile: source.profile, ...(Object.keys(source.projectItems).length > 0 ? { project_items: source.projectItems } : {}), ...(Object.keys(source.projectKeys).length > 0 ? { project_keys: source.projectKeys } : {}) })),
    project_links: links.links.map((link) => ({ id: link.id, source_id: link.sourceId, project: link.project, company: link.company, flow_project_id: link.flowProjectId, confirmed_at: link.confirmedAt })),
    item_overrides: links.overrides.map((override) => ({ source_id: override.sourceId, item_id: override.itemId, flow_project_id: override.flowProjectId })),
    dismissed: links.dismissed.map((entry) => ({ source_id: entry.sourceId, project: entry.project, company: entry.company, flow_project_id: entry.flowProjectId })),
    renames: links.renames.map((entry) => ({ source_id: entry.sourceId, from: entry.from, to: entry.to, status: entry.status })),
  }
  const file = linksPath(vaultRoot)
  try {
    writeAtomic({ path: file, contents: Buffer.from(`${JSON.stringify(body, null, 2)}\n`, 'utf8'), baseRevision: readFileRevision(file)?.revision ?? null, backupsRoot: vault.backups })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Karto could not save the links' }
  }
}

export function newId(): string {
  return randomUUID()
}
