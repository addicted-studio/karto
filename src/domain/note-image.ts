/**
 * A picture pasted or dropped into a note is kept as a file beside the note, in an `assets` folder, and the
 * note points at it with `![[assets/name.png]]`; in a folder set up in Obsidian, where its settings say. The file is written once and never over another.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { attachmentFolder, readVaultHabits } from './obsidian-settings'
import { resolveVaultRelative } from './vault-tree'

export const NOTE_IMAGE_BYTES = 25 * 1024 * 1024
const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' }

export type NoteImageResult = { ok: true; embed: string; relativePath: string } | { ok: false; message: string }

/** `2026-11-17 153012`, local time: a pasted picture has no name of its own. */
function stamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export function saveNoteImage(options: { vaultRoot: string; notePath: string; name: string | null; mime: string; bytes: Uint8Array; now?: Date }): NoteImageResult {
  const extension = EXTENSION[options.mime.toLowerCase()]
  if (!extension) return { ok: false, message: 'Karto keeps PNG, JPEG, GIF, WebP and AVIF pictures in notes' }
  if (options.bytes.byteLength === 0) return { ok: false, message: 'That picture is empty' }
  if (options.bytes.byteLength > NOTE_IMAGE_BYTES) return { ok: false, message: 'That picture is larger than 25 MB. Karto did not add it' }
  const beside = options.notePath.includes('/') ? options.notePath.slice(0, options.notePath.lastIndexOf('/')) : ''
  // A folder that came from Obsidian may keep its attachments elsewhere.
  const chosen = attachmentFolder(readVaultHabits(options.vaultRoot), options.notePath)
  const folder = chosen ?? (beside.length > 0 ? `${beside}/assets` : 'assets')
  // The name a file came with, without its path and without anything a link or a file system would trip on.
  const given = (options.name ?? '').replace(/^.*[\\/]/, '').replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[\[\]|#^\\/:*?"<>\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  const stem = given.length > 0 && !/^image$/i.test(given) ? given : `Pasted ${stamp(options.now ?? new Date())}`
  try {
    for (let attempt = 1; attempt <= 200; attempt += 1) {
      const fileName = `${stem}${attempt === 1 ? '' : ` ${attempt}`}.${extension}`
      const relativePath = folder.length > 0 ? `${folder}/${fileName}` : fileName
      const absolute = resolveVaultRelative(options.vaultRoot, relativePath)
      if (existsSync(absolute)) continue
      mkdirSync(dirname(absolute), { recursive: true })
      writeFileSync(absolute, options.bytes, { flag: 'wx' })
      return { ok: true, embed: `![[${chosen === null ? `assets/${fileName}` : relativePath}]]`, relativePath }
    }
    return { ok: false, message: 'Too many pictures with that name beside this note' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'The picture could not be saved' }
  }
}

export function noteImagePath(vaultRoot: string, relativePath: string): string {
  return join(vaultRoot, ...relativePath.split('/'))
}
