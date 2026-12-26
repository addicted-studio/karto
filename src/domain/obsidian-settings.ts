/**
 * What a folder that came from Obsidian says about itself in `.obsidian`: where the day's notes, the templates, the
 * attachments and new notes go. Karto reads these files and never writes them. A folder without them, or without a
 * setting in them, works by Karto's own rules.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatMoment } from './base-expr'
import { DAILY_FOLDER, DAILY_TEMPLATE, dayStamp, TEMPLATES_FOLDER } from './daily'

export interface VaultHabits {
  daily: { folder: string; format: string; template: string }
  templates: { folder: string; dateFormat: string; timeFormat: string }
  /** As Obsidian writes it: `/`, `./`, `./files` beside the note, or a folder. Null when it says nothing. */
  attachments: string | null
  /** Where a note made from a link to nowhere goes. */
  newNotes: { place: 'root' | 'beside' } | { place: 'folder'; folder: string }
}

export function readVaultHabits(vaultRoot: string): VaultHabits {
  const app = settings(vaultRoot, 'app.json')
  const templates = settings(vaultRoot, 'templates.json')
  const place = text(app?.newFileLocation)
  return {
    daily: dailyHabit(vaultRoot),
    templates: {
      folder: folderOf(templates?.folder) || TEMPLATES_FOLDER,
      dateFormat: text(templates?.dateFormat) || 'YYYY-MM-DD',
      timeFormat: text(templates?.timeFormat) || 'HH:mm',
    },
    attachments: text(app?.attachmentFolderPath) || null,
    newNotes: place === 'current' ? { place: 'beside' } : place === 'folder' && folderOf(app?.newFileFolderPath) ? { place: 'folder', folder: folderOf(app?.newFileFolderPath) } : { place: 'root' },
  }
}

/** The day's note: `Journal/2026/12-23.md` for a folder `Journal` and the format `YYYY/MM-DD`. */
export function dayNotePath(habits: VaultHabits, date: Date): string {
  const name = formatMoment(date, habits.daily.format).replace(/^\/+|\/+$/g, '')
  return `${habits.daily.folder ? `${habits.daily.folder}/` : ''}${name || dayStamp(date)}.md`
}

/** The folder a picture put into `notePath` is kept in, or null for Karto's own `assets` beside the note. */
export function attachmentFolder(habits: VaultHabits, notePath: string): string | null {
  if (habits.attachments === null) return null
  const beside = notePath.includes('/') ? notePath.slice(0, notePath.lastIndexOf('/')) : ''
  if (!/^\.(?:\/|$)/.test(habits.attachments)) return folderOf(habits.attachments)
  return [beside, folderOf(habits.attachments.slice(1))].filter((part) => part.length > 0).join('/')
}

/** Where a new note named only by its name goes, for a link written in `fromNote`. */
export function newNoteFolder(habits: VaultHabits, fromNote: string): string {
  if (habits.newNotes.place === 'folder') return habits.newNotes.folder
  return habits.newNotes.place === 'beside' && fromNote.includes('/') ? fromNote.slice(0, fromNote.lastIndexOf('/')) : ''
}

function dailyHabit(vaultRoot: string): VaultHabits['daily'] {
  const core = settings(vaultRoot, 'daily-notes.json')
  const enabled = settings(vaultRoot, 'community-plugins.json')
  const periodic = Array.isArray(enabled) && enabled.includes('periodic-notes') ? record(settings(vaultRoot, 'plugins/periodic-notes/data.json')?.daily) : null
  const found = periodic?.enabled === true ? periodic : core
  if (found) {
    const template = folderOf(found.template)
    return {
      folder: folderOf(found.folder),
      format: text(found.format) || 'YYYY-MM-DD',
      template: template ? (/\.md$/i.test(template) ? template : `${template}.md`) : '',
    }
  }
  // Obsidian writes nothing down while its defaults stand: the day's notes are then at the top of the folder.
  const atTop = settings(vaultRoot, 'app.json') !== null && !has(vaultRoot, DAILY_FOLDER) && names(vaultRoot).some((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name))
  return { folder: atTop ? '' : DAILY_FOLDER, format: 'YYYY-MM-DD', template: DAILY_TEMPLATE }
}

function settings(vaultRoot: string, file: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(readFileSync(join(vaultRoot, '.obsidian', ...file.split('/')), 'utf8').replace(/^\uFEFF/, '')))
  } catch {
    return null
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** A folder as Karto writes it; a way out of the vault counts as nothing said. */
function folderOf(value: unknown): string {
  const parts = text(value).replace(/\\/g, '/').split('/').filter((part) => part.length > 0 && part !== '.')
  return parts.some((part) => part.startsWith('.')) ? '' : parts.join('/')
}

function names(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

function has(vaultRoot: string, name: string): boolean {
  return names(vaultRoot).includes(name)
}
