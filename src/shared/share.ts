/** Sharing a page by a link: what the window shows of it. The key and the token stay in the main process, but for the link itself. */

/** Karto's own share server. Deployed from cloudflare/share.toml. */
export const HOSTED_SHARE_SERVER = 'https://karto-share.karto.workers.dev'

/** Where a link opens: karto.my passes /s on. The Mac sends to the server directly. */
export const HOSTED_SHARE_ADDRESS = 'https://karto.my'

export function shareLink(server: string, id: string, key: string): string {
  return `${server === HOSTED_SHARE_SERVER ? HOSTED_SHARE_ADDRESS : server}/s/${id}#${key}`
}

export interface ShareStatus {
  /** False while Karto does not offer links: the window shows no Share. */
  offered: boolean
  /** The link, or null when the page is not shared. */
  link: string | null
  /** Whoever has the link may change statuses and dates. */
  edit: boolean
  /** There is something on the page a reader could change. */
  canEdit: boolean
  /** How many pages the link holds, or would hold. */
  pages: number
  /** Files too large to go with the page. */
  skipped: number
  sentAt: string | null
  /** The link was turned off here, and the server has not been reached yet. */
  stopping: boolean
  message: string | null
}

/** A page someone else shared, kept in the sidebar. `link` opens it. */
export interface PinnedPage {
  id: string
  title: string
  link: string
}

export interface PinnedPages {
  /** False while Karto does not offer links: the sidebar shows the section only when something is in it. */
  offered: boolean
  pages: PinnedPage[]
}

export type PinResult = { ok: true; page: PinnedPage } | { ok: false; message: string }

/** A shared page's address in a pasted text: the server to ask, its id and key. Null when there is none. */
export function readShareLink(text: string, servers: readonly string[]): { server: string; id: string; key: string } | null {
  const found = /(https?:\/\/[^\s/]+)\/s\/([A-Za-z0-9_-]{16})#([A-Za-z0-9_-]{22})(?![A-Za-z0-9_-])/.exec(text)
  if (!found) return null
  const server = found[1] === HOSTED_SHARE_ADDRESS ? HOSTED_SHARE_SERVER : found[1]!
  return servers.includes(server) ? { server, id: found[2]!, key: found[3]! } : null
}

/** A link in the list in Settings. */
export interface SharedLink {
  id: string
  title: string
  link: string
  stopping: boolean
  message: string | null
}
