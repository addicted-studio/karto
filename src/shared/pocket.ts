/** What the window shows of a pocket: files as icons, to copy or drag into any app. */
export interface PocketItemView {
  id: string
  name: string
  /** As kept: vault-relative for a file of the folder, absolute otherwise. */
  path: string
  absolutePath: string
  inVault: boolean
  /** A Markdown note of the folder: opens in Karto. */
  note: boolean
  exists: boolean
  folder: boolean
  /** The system's icon as a data URL, or null when the file is gone. */
  icon: string | null
}

export interface PocketView {
  id: string
  name: string
  /** False when the pocket is kept from agents. */
  agents: boolean
  items: PocketItemView[]
}

export interface PocketResult {
  ok: boolean
  pockets: PocketView[]
  message: string | null
}

export interface PocketOpenResult {
  ok: boolean
  /** A note of the folder to open in Karto, vault-relative; null when the file opened outside. */
  note: string | null
  message: string | null
}
