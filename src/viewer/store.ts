/** The page behind a link: fetched, opened with the key from the address, and given to the app's screens as if it were a folder. */
import { parseWikiTarget } from '../domain/wiki-link'
import type { FlowBridge, NoteLinkResult } from '../shared/ipc'
import type { ShareBundle } from '../share/bundle'
import { dataPath } from '../share/protocol'
import { bundleName, fileName, fromBase64Url, KEY_BYTES, openBytes } from '../share/seal'

export type Problem = 'off' | 'key' | 'offline'

/** One see-through dot, until a picture is here. */
const EMPTY = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

export class SharedStore {
  bundle: ShareBundle | null = null
  private etag: string | null = null
  private readonly urls = new Map<string, Promise<string | null>>()
  private readonly ready = new Map<string, string>()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly id: string, private readonly key: Uint8Array<ArrayBuffer>) {}

  static from(path: string, keyText: string): SharedStore | null {
    const key = fromBase64Url(keyText)
    const id = path.split('/').filter((part) => part.length > 0)[1] ?? ''
    return key && key.length === KEY_BYTES ? new SharedStore(id, key) : null
  }

  /** Reads the page, or reads it again: true when it is new. */
  async load(): Promise<boolean> {
    let response: Response
    try {
      response = await fetch(dataPath(this.id), { headers: this.etag ? { 'if-none-match': this.etag } : {}, cache: 'no-store' })
    } catch {
      throw 'offline' satisfies Problem
    }
    if (response.status === 304) return false
    if (response.status === 404) throw 'off' satisfies Problem
    if (!response.ok) throw 'offline' satisfies Problem
    const sealed = new Uint8Array(await response.arrayBuffer())
    let bundle: ShareBundle
    try {
      bundle = JSON.parse(new TextDecoder().decode(await openBytes(this.key, bundleName(this.id), sealed))) as ShareBundle
    } catch {
      throw 'key' satisfies Problem
    }
    this.etag = response.headers.get('etag')
    this.bundle = bundle
    this.changed()
    return true
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    for (const listener of this.listeners) listener()
  }

  /** A file of the page as an address the browser can show; null when it did not come with the page. */
  url(name: string): Promise<string | null> {
    const file = this.bundle?.files[name]
    if (!file?.id) return Promise.resolve(null)
    const id = file.id
    let running = this.urls.get(id)
    if (!running) {
      running = (async () => {
        const response = await fetch(dataPath(this.id, id))
        if (!response.ok) return null
        const url = URL.createObjectURL(new Blob([await openBytes(this.key, fileName(this.id, id), new Uint8Array(await response.arrayBuffer()))], { type: file.mime }))
        this.ready.set(id, url)
        return url
      })().catch(() => null)
      this.urls.set(id, running)
      void running.then((url) => {
        if (url === null) this.urls.delete(id)
      })
    }
    return running
  }

  /** The same for a cover, which is asked for while the card is drawn: a dot now, and the picture when it is here. */
  cover = (name: string): string => {
    const file = this.bundle?.files[name]
    const ready = file?.id ? this.ready.get(file.id) : undefined
    if (ready) return ready
    if (file?.id && !this.urls.has(file.id)) void this.url(name).then((url) => { if (url) this.changed() })
    return EMPTY
  }

  resolve(target: string, from: string): NoteLinkResult {
    const parsed = parseWikiTarget(target)
    const heading = parsed.blockId ? `^${parsed.blockId}` : parsed.heading
    const wanted = parsed.path.replace(/^\/+/, '')
    const path = wanted.length === 0 ? from : [`${wanted}.md`, wanted].find((name) => this.page(name) || this.base(name) || this.bundle?.files[name])
    return path ? { status: 'found', relativePath: path, heading, message: null } : { status: 'missing', relativePath: null, heading: null, message: null }
  }

  page(path: string) {
    return this.bundle?.pages.find((page) => page.path === path) ?? null
  }

  base(path: string) {
    return this.bundle?.bases.find((base) => base.path === path) ?? null
  }

  /** The part of the app's bridge that reading needs. */
  bridge(): FlowBridge {
    const reading: Partial<FlowBridge> = {
      readBase: async (path, source) => {
        const found = this.base(source === undefined ? path : source.trim())
        return found ? { ok: true, relativePath: path, base: found.base, notes: found.notes, message: null } : { ok: false, relativePath: path, base: null, notes: [], message: 'This table did not come with the page' }
      },
      readNote: async (path) => {
        const page = this.page(path)
        return { ok: page !== null, relativePath: path, bytes: null, text: page?.text ?? null, revision: null, code: page ? 'ok' : 'missing', message: page ? null : 'This page did not come with the link' }
      },
      resolveNoteLink: async (target, from) => this.resolve(target, from),
      resolveAsset: async (target) => {
        const src = await this.url(target.split('|')[0]!.trim())
        return src ? { status: 'found', src, message: '' } : { status: 'missing', src: null, message: this.bundle?.files[target.split('|')[0]!.trim()] ? 'This file is too large to share' : 'File not found' }
      },
      resolveCanvasLink: async () => ({ relativePath: null }),
      openTrailTarget: async (target) => {
        const url = 'url' in target ? target.url : ''
        if (/^(?:https?|mailto|tel):/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
        return { ok: true, message: null }
      },
      onVaultChanged: (listener) => this.subscribe(() => listener({ relativePaths: [] })),
    }
    return reading as FlowBridge
  }
}
