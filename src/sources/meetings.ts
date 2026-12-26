import { loadWorkspace } from '../domain/workspace'
import type { MeetingView, MeetingsSnapshot, SourceRename, SourceSuggestion, SourceView } from '../shared/meetings'
import type { ProjectRecord } from '../shared/tasks'
import { emptyLinks, newId, readLinks, writeLinks, type LinksFile, type ProjectLink, type RegisteredSource } from './links'
import type { SourceManifest } from './manifest'
import { effectiveManifest, findSources, scanItems, type FoundSource, type SourceItem } from './scan'

export interface LoadedSource {
  id: string
  path: string
  manifest: SourceManifest
  builtin: boolean
  items: SourceItem[]
}

/**
 * Scans every source in the vault and brings Karto's registry up to date: a new folder gets an id, a
 * moved one is found again by its items' ids, and a Daisy library that starts writing its own manifest
 * keeps its links, which move from project slugs to the project ids the manifest gives.
 */
export function loadSources(vaultRoot: string, supportDirectory: string): { sources: LoadedSource[]; links: LinksFile } {
  const found = findSources(vaultRoot)
  const links = readLinks(vaultRoot)
  const before = JSON.stringify(links)
  const sources: LoadedSource[] = []
  const claimed = new Set<string>()
  for (const entry of found) {
    const loaded = register(vaultRoot, entry, links, claimed, sources)
    if (!loaded) continue
    claimed.add(loaded.id)
    sources.push(loaded)
  }
  if (JSON.stringify(links) !== before) writeLinks(vaultRoot, supportDirectory, links)
  return { sources, links }
}

function register(vaultRoot: string, entry: FoundSource, links: LinksFile, claimed: Set<string>, loaded: LoadedSource[]): LoadedSource | null {
  if (entry.manifest) {
    const manifest = entry.manifest
    const id = manifest.source.id
    const items = scanItems(vaultRoot, entry.path, manifest)
    // Two folders with one id: the source is moving between bases. One source, every meeting once.
    const twin = loaded.find((source) => source.id === id)
    if (twin) {
      const seen = new Set(twin.items.map((item) => item.id))
      for (const item of items) if (!seen.has(item.id)) twin.items.push(item)
      twin.manifest = { ...twin.manifest, moving: twin.manifest.moving || manifest.moving }
      return null
    }
    // The folder was read by profile, or its manifest changed its id: carry the links over.
    const previous = links.sources.find((source) => source.path === entry.path && source.id !== id && !claimed.has(source.id))
    if (previous) migrate(links, previous, id, manifest)
    const registered = links.sources.find((source) => source.id === id)
    const projectKeys = Object.fromEntries((manifest.projects ?? []).map((project) => [project.id, project.key.toLowerCase()]))
    if (registered) followIdChanges(registered, manifest, links)
    upsertSource(links, { id, path: entry.path, app: manifest.source.name, profile: 'manifest', projectItems: {}, projectKeys: { ...(registered?.projectKeys ?? {}), ...projectKeys } })
    return { id, path: entry.path, manifest, builtin: false, items }
  }
  const profile = `builtin:${entry.builtin}`
  let registered = links.sources.find((source) => source.profile === profile && source.path === entry.path && !claimed.has(source.id))
  let items: SourceItem[] = []
  if (!registered) {
    items = scanItems(vaultRoot, entry.path, effectiveManifest(entry, 'pending'))
    const ids = new Set(items.map((item) => item.id))
    // The folder moved inside the vault: the same meetings, a new path.
    registered = links.sources.find((source) => source.profile === profile && !claimed.has(source.id) && source.path !== entry.path && !found(vaultRoot, source.path) && ids.size > 0)
    if (registered) registered.path = entry.path
    else {
      registered = { id: newId(), path: entry.path, app: 'Daisy', profile, projectItems: {}, projectKeys: {} }
      links.sources.push(registered)
    }
  }
  const manifest = effectiveManifest(entry, registered.id)
  if (items.length === 0) items = scanItems(vaultRoot, entry.path, manifest)
  followRenames(registered, items, links)
  return { id: registered.id, path: entry.path, manifest, builtin: true, items }
}

/**
 * A source with a registry may replace a project's id once (Daisy: two devices gave one project
 * different ids before they first synchronised, and the earlier wins). The key Karto remembered for the
 * old id finds the project under its new id, and the links follow.
 */
function followIdChanges(registered: RegisteredSource, manifest: SourceManifest, links: LinksFile): void {
  if (!manifest.projects) return
  const live = new Set(manifest.projects.map((project) => project.id))
  const rename = (id: string | null): string | null => {
    if (id === null || live.has(id)) return id
    const key = registered.projectKeys[id]
    const next = key ? manifest.projects!.find((project) => project.key.toLowerCase() === key) : undefined
    return next ? next.id : id
  }
  for (const link of links.links) if (link.sourceId === registered.id) link.project = rename(link.project)
  for (const entry of links.dismissed) if (entry.sourceId === registered.id) entry.project = rename(entry.project)
}

/**
 * A source with no registry names projects by key only, so a rename reads as one key gone and another
 * new. When every item the old key had is now under one new key, the link (and a Not now) follows it
 * and the user is told; when the items split across keys, Karto asks instead of guessing.
 */
function followRenames(source: LinksFile['sources'][number], items: readonly SourceItem[], links: LinksFile): void {
  const current: Record<string, string[]> = {}
  for (const item of items) if (item.projectKey) (current[item.projectKey.toLowerCase()] ??= []).push(item.id)
  const referenced = new Set([...links.links.filter((link) => link.sourceId === source.id && link.project).map((link) => link.project!), ...links.dismissed.filter((entry) => entry.sourceId === source.id && entry.project).map((entry) => entry.project!)])
  for (const key of referenced) {
    if (current[key] || !source.projectItems[key]) continue
    const where = renameTargets(source.projectItems[key]!, current)
    if (where.length !== 1 || links.renames.some((entry) => entry.sourceId === source.id && entry.from === key)) continue
    const to = where[0]!.key
    for (const link of links.links) if (link.sourceId === source.id && link.project === key) link.project = to
    for (const entry of links.dismissed) if (entry.sourceId === source.id && entry.project === key) entry.project = to
    links.renames.push({ sourceId: source.id, from: key, to, status: 'moved' })
  }
  // Remember the keys that are still linked but have no items, so a later scan can still tell where they went.
  const next: Record<string, string[]> = {}
  for (const key of referenced) if (!current[key] && source.projectItems[key]) next[key] = source.projectItems[key]!
  Object.assign(next, current)
  source.projectItems = next
}

/** Where the items of a vanished key are now, by key, most first. Items that vanished too do not count. */
function renameTargets(ids: readonly string[], current: Readonly<Record<string, string[]>>): Array<{ key: string; count: number }> {
  const counts = new Map<string, number>()
  for (const [key, members] of Object.entries(current)) {
    const count = members.filter((id) => ids.includes(id)).length
    if (count > 0) counts.set(key, count)
  }
  return [...counts.entries()].map(([key, count]) => ({ key, count })).sort((left, right) => right.count - left.count)
}

/** Renames to tell the user about: the ones Karto followed, and the ambiguous ones it left for a choice. */
export function renameNotices(sources: readonly LoadedSource[], links: LinksFile, projects: readonly ProjectRecord[]): SourceRename[] {
  const out: SourceRename[] = []
  for (const source of sources) {
    if (!source.builtin) continue
    const registered = links.sources.find((item) => item.id === source.id)
    if (!registered) continue
    const current: Record<string, string[]> = {}
    for (const item of source.items) if (item.projectKey) (current[item.projectKey.toLowerCase()] ??= []).push(item.id)
    for (const link of links.links) {
      if (link.sourceId !== source.id || !link.project) continue
      const project = projects.find((item) => item.id === link.flowProjectId)
      if (!project) continue
      const moved = links.renames.find((entry) => entry.sourceId === source.id && entry.to === link.project && entry.status === 'moved')
      if (moved) {
        out.push({ sourceId: source.id, sourceName: source.manifest.source.name, linkId: link.id, from: moved.from, fromLabel: projectName(source.manifest, moved.from), to: link.project, toLabel: projectName(source.manifest, link.project), candidates: [], flowProjectId: project.id, flowProjectName: project.name, status: 'moved' })
        continue
      }
      if (current[link.project] || !registered.projectItems[link.project]) continue
      if (links.renames.some((entry) => entry.sourceId === source.id && entry.from === link.project && entry.status === 'kept')) continue
      const candidates = renameTargets(registered.projectItems[link.project]!, current).filter((candidate) => !isSystemProject(source.manifest, candidate.key))
      if (candidates.length < 2) continue
      out.push({ sourceId: source.id, sourceName: source.manifest.source.name, linkId: link.id, from: link.project, fromLabel: projectName(source.manifest, link.project), to: null, toLabel: null, candidates: candidates.map((candidate) => ({ key: candidate.key, label: projectName(source.manifest, candidate.key), count: candidate.count })), flowProjectId: project.id, flowProjectName: project.name, status: 'ask' })
    }
  }
  return out
}

/** The user saw a rename Karto followed, or chose to keep a link on a key that is gone. */
export function acknowledgeRename(vaultRoot: string, supportDirectory: string, input: { sourceId: string; from: string; keep: boolean }): { ok: boolean; message: string | null } {
  const links = readLinks(vaultRoot)
  links.renames = links.renames.filter((entry) => !(entry.sourceId === input.sourceId && entry.from === input.from))
  if (input.keep) links.renames.push({ sourceId: input.sourceId, from: input.from, to: null, status: 'kept' })
  const saved = writeLinks(vaultRoot, supportDirectory, links)
  return saved.ok ? { ok: true, message: null } : { ok: false, message: saved.message }
}

function found(vaultRoot: string, path: string): boolean {
  return findSources(vaultRoot).some((source) => source.path === path)
}

function upsertSource(links: LinksFile, source: LinksFile['sources'][number]): void {
  const existing = links.sources.find((item) => item.id === source.id)
  if (existing) Object.assign(existing, source)
  else links.sources.push(source)
}

function migrate(links: LinksFile, from: RegisteredSource, toId: string, manifest: SourceManifest): void {
  const fromId = from.id
  // From a profile, links name project keys; from an earlier manifest, project ids whose keys Karto remembered.
  const projectId = (value: string | null): string | null => {
    if (value === null) return null
    const key = from.profile.startsWith('builtin:') ? value.toLowerCase() : (from.projectKeys[value] ?? null)
    if (manifest.projects?.some((project) => project.id === value)) return value
    return (key ? manifest.projects?.find((project) => project.key.toLowerCase() === key)?.id : undefined) ?? value
  }
  for (const link of links.links) if (link.sourceId === fromId) Object.assign(link, { sourceId: toId, project: projectId(link.project) })
  for (const override of links.overrides) if (override.sourceId === fromId) override.sourceId = toId
  for (const entry of links.dismissed) if (entry.sourceId === fromId) Object.assign(entry, { sourceId: toId, project: projectId(entry.project) })
  for (const entry of links.renames) if (entry.sourceId === fromId) entry.sourceId = toId
  links.sources = links.sources.filter((source) => source.id !== fromId)
}

/**
 * A source project's stable id: from the registry when the source has one, else its key. Keys compare
 * without case, as Daisy does: an older session may say `daisy_folder: Work` for the project `work`.
 */
export function projectIdOf(manifest: SourceManifest, key: string | null): string | null {
  if (!key) return null
  const lower = key.toLowerCase()
  return manifest.projects?.find((project) => project.key.toLowerCase() === lower)?.id ?? lower
}

function projectName(manifest: SourceManifest, id: string): string {
  const project = manifest.projects?.find((item) => item.id === id)
  if (project) return project.name
  return id.length > 0 ? id.charAt(0).toUpperCase() + id.slice(1) : id
}

function isSystemProject(manifest: SourceManifest, id: string): boolean {
  if (manifest.projects) return manifest.projects.find((project) => project.id === id)?.system === true || id === 'inbox' || id === 'notes'
  return id === 'inbox' || id === 'notes'
}

/** The source project and its parent, so a link to a parent covers its children, as in Daisy's Library. */
function projectLineage(manifest: SourceManifest, id: string | null): string[] {
  if (!id) return []
  const parent = manifest.projects?.find((project) => project.id === id)?.parent ?? null
  return parent ? [id, parent] : [id]
}

export function flowProjectFor(source: LoadedSource, item: SourceItem, links: LinksFile): { flowProjectId: string | null; by: MeetingView['linkedBy'] } {
  const override = links.overrides.find((entry) => entry.sourceId === source.id && entry.itemId === item.id)
  if (override) return { flowProjectId: override.flowProjectId, by: 'override' }
  const lineage = projectLineage(source.manifest, projectIdOf(source.manifest, item.projectKey))
  const byProject = links.links.find((link) => link.sourceId === source.id && link.project !== null && lineage.includes(link.project))
  if (byProject) return { flowProjectId: byProject.flowProjectId, by: 'project' }
  if (item.company) {
    const company = normalizeName(item.company)
    const byCompany = links.links.find((link) => link.sourceId === source.id && link.company !== null && normalizeName(link.company) === company)
    if (byCompany) return { flowProjectId: byCompany.flowProjectId, by: 'company' }
  }
  return { flowProjectId: null, by: null }
}

export function meetingView(source: LoadedSource, item: SourceItem, links: LinksFile): MeetingView {
  const projectId = projectIdOf(source.manifest, item.projectKey)
  const placed = flowProjectFor(source, item, links)
  return {
    sourceId: source.id,
    sourceName: source.manifest.source.name,
    id: item.id,
    type: item.type,
    title: item.title,
    date: item.date,
    durationSec: item.durationSec,
    summary: item.summary,
    actions: item.actions,
    path: item.path,
    busy: item.busy,
    unavailable: item.unavailable,
    sourceProject: projectId && !isSystemProject(source.manifest, projectId) ? projectName(source.manifest, projectId) : null,
    company: item.company,
    flowProjectId: placed.flowProjectId,
    linkedBy: placed.by,
    openUrl: source.manifest.source.openItem ? source.manifest.source.openItem.replace('{id}', encodeURIComponent(item.id)) : null,
  }
}

export function meetingsSnapshot(vaultRoot: string, supportDirectory: string): MeetingsSnapshot {
  const { sources, links } = loadSources(vaultRoot, supportDirectory)
  const projects = loadWorkspace({ vaultRoot, supportDirectory }).projects.filter((project) => !project.archived)
  const meetings = sources.flatMap((source) => source.items.map((item) => meetingView(source, item, links)))
  const views: SourceView[] = sources.map((source) => ({
    id: source.id,
    name: source.manifest.source.name,
    path: source.path,
    profile: source.builtin ? 'builtin' : 'manifest',
    moving: source.manifest.moving,
    meetings: source.items.filter((item) => item.type === 'meeting').length,
    notes: source.items.filter((item) => item.type !== 'meeting').length,
    busy: source.items.filter((item) => item.busy).length,
    unavailable: source.items.filter((item) => item.unavailable).length,
  }))
  const linkViews = links.links.flatMap((link) => {
    const source = sources.find((item) => item.id === link.sourceId)
    const project = projects.find((item) => item.id === link.flowProjectId)
    if (!source || !project) return []
    return [{ id: link.id, sourceId: link.sourceId, sourceName: source.manifest.source.name, label: link.project ? projectName(source.manifest, link.project) : link.company ?? '', by: link.project ? 'project' as const : 'company' as const, flowProjectId: project.id, flowProjectName: project.name }]
  })
  return { sources: views, meetings, suggestions: suggest(sources, links, projects), links: linkViews, renames: renameNotices(sources, links, projects) }
}

/**
 * Suggestions are local and deterministic, and only on a strong signal: a source project or a company
 * whose name matches a Karto project. One suggestion per pair, never repeated after “Not now”.
 */
export function suggest(sources: readonly LoadedSource[], links: LinksFile, projects: readonly ProjectRecord[]): SourceSuggestion[] {
  const out: SourceSuggestion[] = []
  for (const source of sources) {
    const candidates = new Map<string, { project: string | null; company: string | null; label: string; count: number }>()
    for (const item of source.items) {
      if (item.type !== 'meeting' || flowProjectFor(source, item, links).flowProjectId) continue
      const projectId = projectIdOf(source.manifest, item.projectKey)
      if (projectId && !isSystemProject(source.manifest, projectId)) {
        const key = `p:${projectId}`
        const entry = candidates.get(key) ?? { project: projectId, company: null, label: projectName(source.manifest, projectId), count: 0 }
        entry.count += 1
        candidates.set(key, entry)
      } else if (item.company) {
        const key = `c:${normalizeName(item.company)}`
        const entry = candidates.get(key) ?? { project: null, company: item.company, label: item.company, count: 0 }
        entry.count += 1
        candidates.set(key, entry)
      }
    }
    for (const candidate of candidates.values()) {
      const names = [candidate.label, ...(candidate.project ? source.manifest.projects?.find((project) => project.id === candidate.project)?.aliases ?? [] : [])].map(normalizeName)
      const match = projects.find((project) => names.includes(normalizeName(project.name)))
      if (!match) continue
      const dismissed = links.dismissed.some((entry) => entry.sourceId === source.id && entry.flowProjectId === match.id && entry.project === candidate.project && (entry.company === null || candidate.company === null || normalizeName(entry.company) === normalizeName(candidate.company)))
      if (dismissed) continue
      out.push({ sourceId: source.id, sourceName: source.manifest.source.name, project: candidate.project, company: candidate.company, label: candidate.label, count: candidate.count, flowProjectId: match.id, flowProjectName: match.name })
    }
  }
  return out.sort((left, right) => right.count - left.count)
}

const LEGAL = new Set(['inc', 'llc', 'ltd', 'gmbh', 'corp', 'co', 'company', 'plc', 'ag', 'sa', 'ooo', 'oao', 'zao', 'pao', 'ao', 'ip'])
const CYRILLIC: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' }

/** Lowercase, Latin, no punctuation, no legal form: “ООО «Акме»” and “Acme Inc.” compare as “akme” and “acme”. */
export function normalizeName(name: string): string {
  const latin = name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[а-яё]/g, (letter) => CYRILLIC[letter] ?? letter)
  return latin.split(/[^a-z0-9]+/).filter((word) => word.length > 0 && !LEGAL.has(word)).join(' ')
}

export function addLink(vaultRoot: string, supportDirectory: string, input: { sourceId: string; project: string | null; company: string | null; flowProjectId: string }, now = new Date()): { ok: boolean; message: string | null } {
  if (!input.project && !input.company) return { ok: false, message: 'Choose a source project or a company to link' }
  const { links } = loadSources(vaultRoot, supportDirectory)
  if (!links.sources.some((source) => source.id === input.sourceId)) return { ok: false, message: 'That source is not in this vault any more' }
  if (!loadWorkspace({ vaultRoot, supportDirectory }).projects.some((project) => project.id === input.flowProjectId)) return { ok: false, message: 'That Karto project is not in this vault' }
  // One source project goes to one Karto project; linking it again moves it.
  links.links = links.links.filter((link) => !(link.sourceId === input.sourceId && ((input.project && link.project === input.project) || (input.company && link.company && normalizeName(link.company) === normalizeName(input.company)))))
  const link: ProjectLink = { id: newId(), sourceId: input.sourceId, project: input.project, company: input.project ? null : input.company, flowProjectId: input.flowProjectId, confirmedAt: now.toISOString() }
  links.links.push(link)
  const saved = writeLinks(vaultRoot, supportDirectory, links)
  return saved.ok ? { ok: true, message: null } : { ok: false, message: saved.message }
}

export function removeLink(vaultRoot: string, supportDirectory: string, linkId: string): { ok: boolean; message: string | null } {
  const links = readLinks(vaultRoot)
  const next = { ...links, links: links.links.filter((link) => link.id !== linkId) }
  const saved = writeLinks(vaultRoot, supportDirectory, next)
  return saved.ok ? { ok: true, message: null } : { ok: false, message: saved.message }
}

export function dismissSuggestion(vaultRoot: string, supportDirectory: string, input: { sourceId: string; project: string | null; company: string | null; flowProjectId: string }): { ok: boolean; message: string | null } {
  const links = readLinks(vaultRoot)
  links.dismissed.push({ sourceId: input.sourceId, project: input.project, company: input.company, flowProjectId: input.flowProjectId })
  const saved = writeLinks(vaultRoot, supportDirectory, links)
  return saved.ok ? { ok: true, message: null } : { ok: false, message: saved.message }
}

export function setItemProject(vaultRoot: string, supportDirectory: string, input: { sourceId: string; itemId: string; flowProjectId: string | null }): { ok: boolean; message: string | null } {
  const links = readLinks(vaultRoot)
  links.overrides = links.overrides.filter((entry) => !(entry.sourceId === input.sourceId && entry.itemId === input.itemId))
  links.overrides.push({ sourceId: input.sourceId, itemId: input.itemId, flowProjectId: input.flowProjectId })
  const saved = writeLinks(vaultRoot, supportDirectory, links)
  return saved.ok ? { ok: true, message: null } : { ok: false, message: saved.message }
}

/** Vault-relative folders of every source; Karto's editor and agents treat them as read-only. */
export function sourceRoots(vaultRoot: string): string[] {
  return findSources(vaultRoot).map((source) => source.path)
}

export { emptyLinks }
