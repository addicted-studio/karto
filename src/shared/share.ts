/** Sharing a page by a link: what the window shows of it. The key and the token stay in the main process, but for the link itself. */

/** Karto's own share server. Deployed from cloudflare/share.toml. */
export const HOSTED_SHARE_SERVER = 'https://karto-share.karto.workers.dev'

/** Where a link opens: karto.my passes /s on. The Mac sends to the server directly. */
const HOSTED_SHARE_ADDRESS = 'https://karto.my'

export function shareLink(server: string, id: string, key: string): string {
  return `${server === HOSTED_SHARE_SERVER ? HOSTED_SHARE_ADDRESS : server}/s/${id}#${key}`
}

export interface ShareStatus {
  /** False while Karto does not offer links: the window shows no Share. */
  offered: boolean
  /** The link, or null when the page is not shared. */
  link: string | null
  /** How many pages the link holds, or would hold. */
  pages: number
  /** Files too large to go with the page. */
  skipped: number
  sentAt: string | null
  /** The link was turned off here, and the server has not been reached yet. */
  stopping: boolean
  message: string | null
}

/** A link in the list in Settings. */
export interface SharedLink {
  id: string
  title: string
  link: string
  stopping: boolean
  message: string | null
}
