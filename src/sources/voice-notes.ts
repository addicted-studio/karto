/**
 * Voice notes from a linked source land in Karto's inbox on their own: a note the person spoke into Daisy
 * (on the phone or the Mac) becomes `inbox/<date> <title>.md` with the summary as its text and the
 * transcript under a heading, or a task in the Inbox when the source heard an action in it. Karto reads
 * the source folder and never writes there; what it already took is remembered in `.karto/imports.json`.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CAPTURE_FOLDER } from '../domain/capture'
import { ensureVault } from '../domain/flow-store'
import { readFileRevision } from '../domain/revision'
import { createTask } from '../domain/workspace'
import { writeAtomic } from '../domain/write-service'
import { loadSources, type LoadedSource } from './meetings'
import { isVoiceNote, type SourceItem } from './scan'

export { isVoiceNote }

/** On a source's first pass only notes this recent are taken; older ones are marked seen, not imported. */
export const FIRST_PASS_DAYS = 7
/** A note with no summary yet waits this long for one (Daisy may write it at once, in the evening, or never), then comes as its transcript. */
export const SUMMARY_GRACE_HOURS = 12

export interface ImportRecord {
  sourceId: string
  itemId: string
  /** The note or task written, vault-relative; null when the item was only marked seen. */
  path: string | null
  at: string
}

export interface ImportsFile {
  items: ImportRecord[]
}

export function importsPath(vaultRoot: string): string {
  return join(vaultRoot, '.karto', 'imports.json')
}

export function readImports(vaultRoot: string): ImportsFile {
  const current = readFileRevision(importsPath(vaultRoot))
  if (!current) return { items: [] }
  try {
    const value = JSON.parse(current.bytes.toString('utf8')) as Record<string, unknown>
    if (value.schema !== 1 || !Array.isArray(value.items)) return { items: [] }
    return {
      items: (value.items as Array<Record<string, unknown>>).flatMap((entry) => (typeof entry.source_id === 'string' && typeof entry.item_id === 'string'
        ? [{ sourceId: entry.source_id, itemId: entry.item_id, path: typeof entry.path === 'string' ? entry.path : null, at: typeof entry.at === 'string' ? entry.at : '' }]
        : [])),
    }
  } catch {
    return { items: [] }
  }
}

export function writeImports(vaultRoot: string, supportDirectory: string, imports: ImportsFile): { ok: true } | { ok: false; message: string } {
  const vault = ensureVault(vaultRoot, supportDirectory)
  if (!vault.ok) return { ok: false, message: vault.message }
  const body = { schema: 1, items: imports.items.map((item) => ({ source_id: item.sourceId, item_id: item.itemId, path: item.path, at: item.at })) }
  const file = importsPath(vaultRoot)
  try {
    writeAtomic({ path: file, contents: Buffer.from(`${JSON.stringify(body, null, 2)}\n`, 'utf8'), baseRevision: readFileRevision(file)?.revision ?? null, backupsRoot: vault.backups })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Karto could not save the imports' }
  }
}

/**
 * The voice notes of a source that are waiting: in its inbox or its notes project (a voice note goes to the
 * notes project by default, and to a real project only when the person says so), finished, with a summary or
 * past the grace for one, and not taken before.
 */
export function pendingVoiceNotes(source: LoadedSource, imports: ImportsFile, now: Date): SourceItem[] {
  const taken = new Set(imports.items.filter((item) => item.sourceId === source.id).map((item) => item.itemId))
  const loose = new Set(['inbox', 'notes', ...(source.manifest.projects ?? []).filter((project) => project.system).map((project) => project.key.toLowerCase())])
  const grace = now.getTime() - SUMMARY_GRACE_HOURS * 60 * 60 * 1000
  return source.items.filter((item) => {
    if (!item.voice || item.busy || item.unavailable || taken.has(item.id)) return false
    if (item.projectKey !== null && !loose.has(item.projectKey.toLowerCase())) return false
    if (item.summary === null) {
      const stamp = item.date ? new Date(item.date).getTime() : Number.NaN
      if (Number.isFinite(stamp) && stamp > grace) return false
    }
    return true
  })
}

/** `inbox/2026-11-07 09-15 Call the bank.md`: the note's own moment, then its title, safe as a file name. */
export function voiceNotePath(item: SourceItem, now: Date): string {
  const when = item.date ? new Date(item.date) : now
  const moment = Number.isFinite(when.getTime()) ? when : now
  const stamp = `${moment.getFullYear()}-${pad(moment.getMonth() + 1)}-${pad(moment.getDate())} ${pad(moment.getHours())}-${pad(moment.getMinutes())}`
  const words = item.title.replace(/[\\/:*?"<>|\u0000-\u001f#[\]]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ').slice(0, 60).trim()
  return `${CAPTURE_FOLDER}/${words.length > 0 ? `${stamp} ${words}` : stamp}.md`
}

/** The note: the summary as the text (the transcript when there is none), the transcript under its heading, the link back. */
export function voiceNoteText(item: SourceItem, transcript: string | null, openUrl: string | null, sourceName: string): string {
  const date = (item.date ?? '').slice(0, 10)
  const head = ['---', 'type: inbox', ...(date ? [`date: ${date}`] : []), `source: ${sourceName.toLowerCase()}`, `source_item: ${item.id}`, 'tags: [voice]', '---', '']
  const text = item.summary ?? (transcript ? plainTranscript(transcript) : '')
  const parts = [`# ${item.title}`, '', text.trim()]
  if (item.summary && transcript && transcript.trim().length > 0) parts.push('', '## Transcript', '', transcript.trim())
  if (openUrl) parts.push('', `[Open in ${sourceName}](${openUrl})`)
  return `${head.join('\n')}\n${parts.join('\n')}\n`
}

/** The task's body when the source heard actions: the summary, the actions as a checklist, the link back. */
export function voiceTaskBody(item: SourceItem, openUrl: string | null, sourceName: string): string {
  const parts: string[] = []
  if (item.summary) parts.push(item.summary.trim(), '')
  parts.push(...item.actions.map((action) => `- [ ] ${action}`))
  if (openUrl) parts.push('', `[Open in ${sourceName}](${openUrl})`)
  return `${parts.join('\n')}\n`
}

/** Speaker stamps off, so a one-voice note reads as the person's words. */
function plainTranscript(transcript: string): string {
  return transcript.split('\n').map((line) => line.replace(/^\s*\*\*\[[^\]]*\]\*\*\s*/, '').replace(/^\s*\[\d+:\d{2}(?::\d{2})?\]\s*(?:[^:]{1,40}:\s*)?/, '')).join('\n').trim()
}

export interface ImportResult {
  notes: string[]
  tasks: string[]
  message: string | null
}

/**
 * One pass over every source: new voice notes become inbox notes or inbox tasks, each once. A source seen
 * for the first time gives up only its last week; everything older is marked as seen so an old library
 * does not flood the inbox.
 */
export function importVoiceNotes(vaultRoot: string, supportDirectory: string, readText: (source: LoadedSource, item: SourceItem) => string | null, now = new Date()): ImportResult {
  const { sources } = loadSources(vaultRoot, supportDirectory)
  const imports = readImports(vaultRoot)
  const result: ImportResult = { notes: [], tasks: [], message: null }
  const stamp = now.toISOString()
  let changed = false
  for (const source of sources) {
    const firstPass = !imports.items.some((item) => item.sourceId === source.id)
    const cutoff = new Date(now.getTime() - FIRST_PASS_DAYS * 24 * 60 * 60 * 1000).toISOString()
    for (const item of pendingVoiceNotes(source, imports, now)) {
      if (firstPass && item.date && item.date < cutoff) {
        imports.items.push({ sourceId: source.id, itemId: item.id, path: null, at: stamp })
        changed = true
        continue
      }
      const openUrl = source.manifest.source.openItem ? source.manifest.source.openItem.replace('{id}', encodeURIComponent(item.id)) : null
      const name = source.manifest.source.name
      let path: string | null = null
      if (item.actions.length > 0) {
        const made = createTask({ vaultRoot, supportDirectory, actor: `Karto (${name})` }, {
          title: item.title,
          body: voiceTaskBody(item, openUrl, name),
          area: 'work',
          projectId: null,
          status: 'backlog',
          priority: 'p2',
          dueDate: null,
          inbox: true,
          sources: [{ kind: 'meeting', sourceId: source.id, itemId: item.id, title: item.title }],
        })
        if (!made.ok) {
          result.message = made.message
          continue
        }
        path = made.workspace?.tasks.find((task) => task.id === made.createdTaskId)?.path ?? null
        result.tasks.push(path ?? item.id)
      } else {
        path = voiceNotePath(item, now)
        try {
          const absolute = join(vaultRoot, path)
          mkdirSync(dirname(absolute), { recursive: true })
          let target = absolute
          let counter = 2
          while (existsSync(target)) {
            path = voiceNotePath(item, now).replace(/\.md$/, ` ${counter}.md`)
            target = join(vaultRoot, path)
            counter += 1
          }
          writeFileSync(target, voiceNoteText(item, readText(source, item), openUrl, name), { flag: 'wx' })
        } catch (error) {
          result.message = error instanceof Error ? error.message : 'The note could not be written'
          continue
        }
        result.notes.push(path)
      }
      imports.items.push({ sourceId: source.id, itemId: item.id, path, at: stamp })
      changed = true
    }
  }
  if (changed) {
    const saved = writeImports(vaultRoot, supportDirectory, imports)
    if (!saved.ok) result.message = saved.message
  }
  return result
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}
