/**
 * Pages shared by a link: made and turned off from the page, sent again a moment after the page changes, for as
 * long as Karto is open. The links' keys and tokens are encrypted with safeStorage and are not in the folder.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, safeStorage } from 'electron'
import type { BaseNote } from '../domain/bases'
import type { PropertyValue } from '../domain/properties'
import { editsWait, newShare, publishShare, stopShare, takeEdits, type ShareRecord } from '../share/client'
import { collectShare } from '../share/collect'
import { HOSTED_SHARE_SERVER, shareLink, type SharedLink, type ShareStatus } from '../shared/share'
import { IPC } from '../shared/ipc'
import { onlineOffered } from '../storage/online'
import { readLocalSettings } from '../storage/settings'

const CHANGE_DELAY_MS = 5_000
const INTERVAL_MS = 5 * 60_000
/** How often Karto looks for readers' changes. */
const EDITS_MS = process.env.FLOW_E2E === '1' ? 2_000 : 60_000

export interface ShareController {
  folderChanged(): void
  /** Pages were renamed or moved in Karto: their links go with them. */
  moved(pairs: ReadonlyArray<readonly [string, string]>): void
}

export function registerShareIpc(settingsDirectory: string, everyFile: () => Promise<BaseNote[] | null>, writeProperty: (path: string, key: string, value: PropertyValue) => Promise<boolean>): ShareController {
  const plain = process.env.FLOW_E2E === '1'
  const file = join(settingsDirectory, plain ? 'shares.e2e' : 'shares.bin')
  const canKeep = (): boolean => plain || safeStorage.isEncryptionAvailable()
  const server = (process.env.FLOW_SHARE_SERVER ?? HOSTED_SHARE_SERVER).replace(/\/+$/, '')
  const vaultRoot = (): string | null => {
    const read = readLocalSettings(settingsDirectory)
    return read.readable ? read.settings.vaultPath : null
  }
  /** Throws when the list is there and cannot be read: writing over it would lose the way to turn links off. */
  const read = (): ShareRecord[] => {
    if (!existsSync(file)) return []
    const text = plain ? readFileSync(file, 'utf8') : safeStorage.decryptString(readFileSync(file))
    return JSON.parse(text) as ShareRecord[]
  }
  const write = (records: ShareRecord[]): void => {
    mkdirSync(settingsDirectory, { recursive: true })
    const text = JSON.stringify(records)
    const temporary = `${file}.${process.pid}.tmp`
    writeFileSync(temporary, plain ? text : safeStorage.encryptString(text), { mode: 0o600 })
    renameSync(temporary, file)
  }
  const update = (id: string, patch: Partial<ShareRecord>): void => write(read().map((record) => (record.id === id ? { ...record, ...patch } : record)))
  const find = (path: string): ShareRecord | null => {
    const vault = vaultRoot()
    return read().find((record) => record.vault === vault && record.path === path) ?? null
  }
  const changed = (): void => {
    for (const open of BrowserWindow.getAllWindows()) if (!open.isDestroyed()) open.webContents.send(IPC.shareChanged)
  }
  // One thing at a time: a page is never sent after its link was turned off.
  let last: Promise<unknown> = Promise.resolve()
  const queued = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work, work)
    last = next.catch(() => undefined)
    return next
  }

  /** Readers' changes go into the notes. Answers the last one that did, for the server to let go of. */
  const take = async (record: ShareRecord, all: readonly BaseNote[]): Promise<number> => (
    takeEdits(record, all, async (path, key, value) => vaultRoot() === record.vault && await writeProperty(path, key, value))
  )
  const send = async (id: string, all: readonly BaseNote[]): Promise<void> => {
    const record = read().find((item) => item.id === id)
    if (!record || record.stopping) return
    try {
      const upto = await take(record, all)
      const sent = await publishShare(record, upto > 0 ? await everyFile() ?? all : all, upto)
      if (sent !== record.sent || record.problem) update(id, { sent, problem: null })
    } catch (error) {
      update(id, { problem: words(error) })
    }
  }
  const stop = async (id: string): Promise<void> => {
    const record = read().find((item) => item.id === id)
    if (!record) return
    if (record.sent?.edit && record.vault === vaultRoot()) {
      // What readers changed before the link goes is not lost with it.
      const all = await everyFile()
      if (all) await take(record, all).catch(() => 0)
    }
    update(id, { stopping: true })
    try {
      await stopShare(record)
      write(read().filter((item) => item.id !== id))
    } catch (error) {
      update(id, { problem: words(error) })
    }
  }

  const status = async (path: string, message: string | null = null): Promise<ShareStatus> => {
    const status: ShareStatus = { offered: onlineOffered(settingsDirectory), link: null, edit: false, canEdit: false, pages: 0, skipped: 0, sentAt: null, stopping: false, message }
    if (!status.offered) return status
    try {
      if (!canKeep()) return { ...status, message: 'This Mac cannot keep the link’s key safely' }
      const record = find(path)
      if (record?.sent) return { ...status, link: shareLink(record.server, record.id, record.key), edit: record.edit === true, canEdit: record.sent.editable !== false, pages: record.sent.pages, skipped: record.sent.skipped, sentAt: record.sent.at, stopping: record.stopping, message: message ?? record.problem }
      const vault = vaultRoot()
      const all = vault ? await everyFile() : null
      if (!vault || !all) return { ...status, message: 'Open a folder first' }
      const { bundle, skipped, editable } = collectShare(vault, path, all, (found) => found.absolute)
      return { ...status, canEdit: editable.length > 0, pages: bundle.pages.length, skipped }
    } catch (error) {
      return { ...status, message: message ?? words(error) }
    }
  }

  ipcMain.handle(IPC.shareStatus, (_event, path: unknown) => status(String(path)))
  ipcMain.handle(IPC.shareCreate, (_event, input: unknown) => queued(async () => {
    const path = String(input)
    if (!onlineOffered(settingsDirectory) || !canKeep()) return status(path)
    let record: ShareRecord | null = null
    try {
      const vault = vaultRoot()
      const all = vault ? await everyFile() : null
      if (!vault || !all) return await status(path, 'Open a folder first')
      if (find(path)) return await status(path)
      record = newShare(vault, path, server)
      // Kept before anything is sent, so that whatever reaches the server can be taken off it.
      write([...read(), record])
      update(record.id, { sent: await publishShare(record, all) })
      changed()
      return await status(path)
    } catch (error) {
      if (record) await stop(record.id)
      return status(path, words(error))
    }
  }))
  ipcMain.handle(IPC.shareStop, (_event, input: unknown) => queued(async () => {
    const path = String(input)
    try {
      const record = find(path)
      if (record) await stop(record.id)
    } catch (error) {
      return status(path, words(error))
    }
    changed()
    return status(path)
  }))

  ipcMain.handle(IPC.shareSetEdit, (_event, input: unknown, on: unknown) => queued(async () => {
    const path = String(input)
    try {
      const all = await everyFile()
      const record = find(path)
      if (!record || record.stopping || !all) return await status(path)
      // Changes already made are taken before the door closes.
      const upto = await take(record, all)
      const next = { ...record, edit: on === true }
      const sent = await publishShare(next, upto > 0 ? await everyFile() ?? all : all, upto)
      update(record.id, { edit: next.edit, sent, problem: null })
    } catch (error) {
      return status(path, words(error))
    }
    changed()
    return status(path)
  }))

  const list = (): SharedLink[] => read().map((record) => ({
    id: record.id,
    title: (record.path.split('/').pop() ?? record.path).replace(/\.(?:md|base)$/i, ''),
    link: shareLink(record.server, record.id, record.key),
    stopping: record.stopping,
    message: record.stopping ? 'The link still works. Karto will turn it off when it reaches the server' : record.problem,
  }))
  ipcMain.handle(IPC.shareList, () => list())
  ipcMain.handle(IPC.shareStopLink, (_event, id: unknown) => queued(async () => {
    await stop(String(id))
    changed()
    return list()
  }))

  const round = (): Promise<void> => queued(async () => {
    const vault = vaultRoot()
    let records: ShareRecord[]
    try {
      records = read()
    } catch (error) {
      console.error('Karto could not read its shared links:', error)
      return
    }
    for (const record of records.filter((item) => item.stopping)) await stop(record.id)
    const mine = records.filter((item) => !item.stopping && item.vault === vault)
    if (mine.length > 0) {
      const all = await everyFile()
      if (all) for (const record of mine) await send(record.id, all)
    }
    if (records.length > 0) changed()
  })
  let timer: NodeJS.Timeout | null = null
  const folderChanged = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void round()
    }, CHANGE_DELAY_MS)
  }
  setTimeout(() => void round(), 10_000)
  setInterval(() => void round(), INTERVAL_MS)
  let looking = false
  const look = async (): Promise<void> => {
    if (looking) return
    looking = true
    try {
      const vault = vaultRoot()
      for (const record of read()) {
        if (!record.sent?.edit || record.stopping || record.vault !== vault || !(await editsWait(record))) continue
        await round()
        break
      }
    } catch {
      // The list cannot be read: round() says so.
    } finally {
      looking = false
    }
  }
  setInterval(() => void look(), EDITS_MS)
  app.on('browser-window-focus', () => void look())

  return {
    folderChanged,
    moved(pairs) {
      const vault = vaultRoot()
      const to = new Map(pairs)
      void queued(async () => {
        const records = read()
        if (!records.some((record) => record.vault === vault && to.has(record.path))) return
        write(records.map((record) => (record.vault === vault && to.has(record.path) ? { ...record, path: to.get(record.path)! } : record)))
        changed()
        folderChanged()
      }).catch((error: unknown) => console.error('Karto could not move a shared link:', error))
    },
  }
}

function words(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong'
}
