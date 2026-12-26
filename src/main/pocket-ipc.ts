/**
 * The pockets' side effects: file icons from the system (see `file-icons.ts`), a file put on the clipboard so ⌘V pastes it into
 * any app, a real file drag out of the window, opening, and the file picker. The pockets themselves are
 * read and written by `src/domain/pocket.ts`.
 */
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { clipboard, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { absolutePathOf, addItem, addPocket, findItem, isInsideVault, linkNote, moveItem, pocketPathFor, readPockets, removeItem, removePocket, renamePocket, setPocketAgents, writePockets, type PocketFile } from '../domain/pocket'
import { resolveVaultRelative } from '../domain/vault-tree'
import { fileDragIcon, fileIconDataUrl, setIconCacheDirectory } from './file-icons'
import { IPC } from '../shared/ipc'
import type { PocketItemView, PocketResult, PocketView } from '../shared/pocket'
import { readLocalSettings } from '../storage/settings'

const run = promisify(execFile)

export function registerPocketIpc(settingsDirectory: string, pickFiles: (parent: BrowserWindow) => Promise<string[]>, notify: () => void): void {
  setIconCacheDirectory(settingsDirectory)
  const vault = (): string | null => {
    const read = readLocalSettings(settingsDirectory)
    return read.readable ? read.settings.vaultPath : null
  }

  const view = async (root: string, file: PocketFile, message: string | null): Promise<PocketResult> => {
    const pockets: PocketView[] = []
    for (const pocket of file.pockets) {
      const items: PocketItemView[] = []
      for (const item of pocket.items) {
        const absolute = absolutePathOf(root, item)
        const exists = existsSync(absolute)
        let folder = false
        try {
          folder = exists && statSync(absolute).isDirectory()
        } catch {
          folder = false
        }
        items.push({
          id: item.id,
          name: basename(item.path),
          path: item.path,
          absolutePath: absolute,
          inVault: isInsideVault(item),
          note: isInsideVault(item) && /\.md$/i.test(item.path),
          exists,
          folder,
          icon: exists ? await fileIconDataUrl(absolute, folder) : null,
        })
      }
      pockets.push({ id: pocket.id, name: pocket.name, agents: pocket.agents, items })
    }
    return { ok: message === null, pockets, message }
  }

  const save = async (root: string, file: PocketFile): Promise<PocketResult> => {
    const written = writePockets(root, settingsDirectory, file)
    notify()
    return view(root, file, written.ok ? null : written.message)
  }

  const empty: PocketResult = { ok: false, pockets: [], message: 'Open a folder first' }

  ipcMain.handle(IPC.pocketList, async () => {
    const root = vault()
    return root ? view(root, readPockets(root), null) : empty
  })

  ipcMain.handle(IPC.pocketAdd, async (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.pocketId !== 'string') return empty
    const paths = Array.isArray(input.paths) ? input.paths.filter((path): path is string => typeof path === 'string' && path.trim().length > 0) : []
    const links = Array.isArray(input.links) ? input.links.filter((link): link is { url: string; title: string } => isRecord(link) && typeof link.url === 'string') : []
    let problem: string | null = null
    for (const link of links.slice(0, 20)) {
      const made = writeLinkNote(root, link.url, typeof link.title === 'string' ? link.title : '')
      if (made.ok) paths.push(made.relativePath)
      else problem = made.message
    }
    // A drop on a tile places what was dropped before it, new or already there; elsewhere new files go last.
    const beforeId = typeof input.beforeId === 'string' || input.beforeId === null ? input.beforeId : undefined
    let file = readPockets(root)
    for (const path of paths) {
      const added = addItem(file, input.pocketId, pocketPathFor(root, path))
      file = added.file
      if (beforeId !== undefined && added.item) file = moveItem(file, input.pocketId, added.item.id, beforeId)
    }
    const saved = await save(root, file)
    return problem && saved.ok ? { ...saved, ok: false, message: problem } : saved
  })

  ipcMain.handle(IPC.pocketAgents, async (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.pocketId !== 'string' || typeof input.agents !== 'boolean') return empty
    return save(root, setPocketAgents(readPockets(root), input.pocketId, input.agents))
  })

  ipcMain.handle(IPC.pocketPick, async (event, pocketId: unknown) => {
    const root = vault()
    if (!root || typeof pocketId !== 'string') return empty
    const window = windowOf(event.sender.id)
    const picked = window ? await pickFiles(window) : []
    if (picked.length === 0) return view(root, readPockets(root), null)
    let file = readPockets(root)
    for (const path of picked) file = addItem(file, pocketId, pocketPathFor(root, path)).file
    return save(root, file)
  })

  ipcMain.handle(IPC.pocketRemove, async (_event, itemId: unknown) => {
    const root = vault()
    if (!root || typeof itemId !== 'string') return empty
    return save(root, removeItem(readPockets(root), itemId))
  })

  ipcMain.handle(IPC.pocketMove, async (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.pocketId !== 'string' || typeof input.itemId !== 'string') return empty
    return save(root, moveItem(readPockets(root), input.pocketId, input.itemId, typeof input.beforeId === 'string' ? input.beforeId : null))
  })

  ipcMain.handle(IPC.pocketCreate, async (_event, name: unknown) => {
    const root = vault()
    if (!root || typeof name !== 'string') return empty
    return save(root, addPocket(readPockets(root), name).file)
  })

  ipcMain.handle(IPC.pocketRename, async (_event, input: unknown) => {
    const root = vault()
    if (!root || !isRecord(input) || typeof input.pocketId !== 'string' || typeof input.name !== 'string') return empty
    return save(root, renamePocket(readPockets(root), input.pocketId, input.name))
  })

  ipcMain.handle(IPC.pocketDelete, async (_event, pocketId: unknown) => {
    const root = vault()
    if (!root || typeof pocketId !== 'string') return empty
    return save(root, removePocket(readPockets(root), pocketId))
  })

  // ⌘C on a tile: the file itself goes to the clipboard, as Finder would put it, so ⌘V in a chat attaches it.
  ipcMain.handle(IPC.pocketCopy, async (_event, itemId: unknown) => {
    const root = vault()
    const found = root && typeof itemId === 'string' ? findItem(readPockets(root), itemId) : null
    if (!root || !found) return { ok: false, message: 'That file is not in a pocket any more' }
    const absolute = absolutePathOf(root, found.item)
    if (!existsSync(absolute)) return { ok: false, message: 'That file is not there any more' }
    try {
      if (process.platform === 'darwin') {
        // Electron's clipboard carries text, images and bookmarks, not files; the system does, through a file reference.
        const escaped = absolute.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        await run('osascript', ['-e', `set the clipboard to (POSIX file "${escaped}")`], { timeout: 10_000 })
      } else {
        clipboard.writeText(absolute)
      }
      return { ok: true, message: null }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The clipboard refused the file' }
    }
  })

  // A drag that leaves the window carries the real file.
  ipcMain.on(IPC.pocketDrag, (event, itemId: unknown) => {
    const root = vault()
    const found = root && typeof itemId === 'string' ? findItem(readPockets(root), itemId) : null
    if (!root || !found) return
    const absolute = absolutePathOf(root, found.item)
    if (!existsSync(absolute)) return
    let folder = false
    try {
      folder = statSync(absolute).isDirectory()
    } catch {
      folder = false
    }
    try {
      event.sender.startDrag({ file: absolute, icon: fileDragIcon(absolute, folder) })
    } catch {
      // No drag is better than a crash: the tile stays where it was.
    }
  })

  ipcMain.handle(IPC.pocketOpen, async (_event, itemId: unknown) => {
    const root = vault()
    const found = root && typeof itemId === 'string' ? findItem(readPockets(root), itemId) : null
    if (!root || !found) return { ok: false, note: null, message: 'That file is not in a pocket any more' }
    if (isInsideVault(found.item) && /\.md$/i.test(found.item.path)) return { ok: true, note: found.item.path, message: null }
    const absolute = absolutePathOf(root, found.item)
    const error = await shell.openPath(absolute)
    return { ok: error === '', note: null, message: error === '' ? null : error }
  })

  ipcMain.handle(IPC.pocketReveal, async (_event, itemId: unknown) => {
    const root = vault()
    const found = root && typeof itemId === 'string' ? findItem(readPockets(root), itemId) : null
    if (!root || !found) return { ok: false, message: 'That file is not in a pocket any more' }
    shell.showItemInFolder(absolutePathOf(root, found.item))
    return { ok: true, message: null }
  })
}

export function pickPocketFiles(): (parent: BrowserWindow) => Promise<string[]> {
  return async (parent) => {
    if (process.env.FLOW_E2E === '1') {
      const picked = process.env.FLOW_E2E_PICK_POCKET
      return typeof picked === 'string' && picked.trim().length > 0 ? picked.split('\n').filter((path) => path.length > 0) : []
    }
    const result = await dialog.showOpenDialog(parent, {
      title: 'Add to the pocket',
      buttonLabel: 'Add',
      message: 'Any file or folder. The pocket keeps a reference, not a copy',
      properties: ['openFile', 'openDirectory', 'multiSelections'],
    })
    return result.canceled ? [] : result.filePaths
  }
}

/** A dropped link as a note in inbox/, never over an existing file. */
function writeLinkNote(root: string, url: string, title: string): { ok: true; relativePath: string } | { ok: false; message: string } {
  const note = linkNote(url, title, new Date())
  if (!note) return { ok: false, message: 'Only http and https links can be kept' }
  try {
    let relativePath = note.relativePath
    let target = resolveVaultRelative(root, relativePath)
    mkdirSync(dirname(target), { recursive: true })
    let counter = 2
    while (existsSync(target)) {
      relativePath = note.relativePath.replace(/\.md$/, ` ${counter}.md`)
      target = resolveVaultRelative(root, relativePath)
      counter += 1
    }
    writeFileSync(target, note.text, { flag: 'wx' })
    return { ok: true, relativePath }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'The link could not be kept' }
  }
}

function windowOf(webContentsId: number): BrowserWindow | null {
  const { BrowserWindow } = require('electron') as typeof import('electron')
  return BrowserWindow.getAllWindows().find((window) => window.webContents.id === webContentsId) ?? null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
