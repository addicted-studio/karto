/**
 * Pages others shared, kept in the sidebar. A link is a page's address and its key, so the list is encrypted with
 * safeStorage like the links of one's own. The page itself is the same one a browser opens, in a frame of its own:
 * it has nothing of the window's, neither the folder nor the bridge.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, clipboard, ipcMain, safeStorage, session } from 'electron'
import type { ShareBundle } from '../share/bundle'
import { dataPath } from '../share/protocol'
import { bundleName, fromBase64Url, openBytes } from '../share/seal'
import { HOSTED_SHARE_ADDRESS, HOSTED_SHARE_SERVER, readShareLink, shareLink, type PinnedPages, type PinResult } from '../shared/share'
import { IPC } from '../shared/ipc'
import { onlineOffered } from '../storage/online'

interface Pin {
  id: string
  key: string
  server: string
  title: string
}

const TIMEOUT_MS = 20_000

export function registerPinnedIpc(settingsDirectory: string): void {
  const plain = process.env.FLOW_E2E === '1'
  const file = join(settingsDirectory, plain ? 'pinned.e2e' : 'pinned.bin')
  const own = process.env.FLOW_SHARE_SERVER?.replace(/\/+$/, '')
  const servers = [HOSTED_SHARE_SERVER, ...(own ? [own] : [])]
  const read = (): Pin[] => {
    if (!existsSync(file)) return []
    return JSON.parse(plain ? readFileSync(file, 'utf8') : safeStorage.decryptString(readFileSync(file))) as Pin[]
  }
  const write = (pins: Pin[]): void => {
    mkdirSync(settingsDirectory, { recursive: true })
    const text = JSON.stringify(pins)
    writeFileSync(`${file}.tmp`, plain ? text : safeStorage.encryptString(text), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
    for (const open of BrowserWindow.getAllWindows()) if (!open.isDestroyed()) open.webContents.send(IPC.pinnedChanged)
  }
  const shown = (pin: Pin) => ({ id: pin.id, title: pin.title, link: shareLink(pin.server, pin.id, pin.key) })
  const list = (): PinnedPages => {
    const offered = onlineOffered(settingsDirectory)
    try {
      return { offered, pages: read().map(shown) }
    } catch (error) {
      console.error('Karto could not read the pinned pages:', error)
      return { offered, pages: [] }
    }
  }

  ipcMain.handle(IPC.pinnedPages, () => list())
  ipcMain.handle(IPC.copiedShareLink, async () => {
    const found = readShareLink((await clipboard.readText()).slice(0, 20_000), servers)
    return found ? shareLink(found.server, found.id, found.key) : null
  })
  ipcMain.handle(IPC.pinPage, async (_event, text: unknown): Promise<PinResult> => {
    const found = readShareLink(String(text).slice(0, 20_000), servers)
    if (!found) return { ok: false, message: 'Copy the whole Karto link and try again' }
    if (!plain && !safeStorage.isEncryptionAvailable()) return { ok: false, message: 'This Mac cannot keep the link’s key safely' }
    try {
      const title = await titleOf(found)
      const pins = read()
      const pin: Pin = { ...found, title }
      write(pins.some((item) => item.id === pin.id) ? pins.map((item) => (item.id === pin.id ? pin : item)) : [...pins, pin])
      return { ok: true, page: shown(pin) }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'The page could not be added' }
    }
  })
  ipcMain.handle(IPC.unpinPage, (_event, id: unknown) => {
    write(read().filter((item) => item.id !== id))
    return list()
  })

  // The share server lets no page frame it. Karto's own window may, and only there is the ban taken off.
  const frames = [HOSTED_SHARE_ADDRESS, ...servers].map((server) => `${server}/s/*`)
  session.defaultSession.webRequest.onHeadersReceived({ urls: frames }, (details, answer) => {
    if (details.resourceType !== 'subFrame') return answer({})
    const headers: Record<string, string[]> = {}
    for (const [name, value] of Object.entries(details.responseHeaders ?? {})) {
      if (/^x-frame-options$/i.test(name)) continue
      headers[name] = /^content-security-policy$/i.test(name) ? value.map((item) => item.replace(/;?\s*frame-ancestors[^;]*/i, '')) : value
    }
    answer({ responseHeaders: headers })
  })
}

/** The page's name, which also says that the link works. */
async function titleOf(link: { server: string; id: string; key: string }): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${link.server}${dataPath(link.id)}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new Error('Karto could not reach the server. Check the connection')
  }
  if (response.status === 404) throw new Error('This link no longer works. Ask for a new one')
  if (!response.ok) throw new Error(`The server answered ${response.status}`)
  const key = fromBase64Url(link.key)
  try {
    const bundle = JSON.parse(new TextDecoder().decode(await openBytes(key!, bundleName(link.id), new Uint8Array(await response.arrayBuffer())))) as ShareBundle
    return bundle.title.slice(0, 200) || 'Shared page'
  } catch {
    throw new Error('Copy the whole Karto link and try again')
  }
}
