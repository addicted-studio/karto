/** The addresses and limits of the share server, for the Mac, the Worker and the viewer. */

/** A link's id, and a sealed file's. */
export const SHARE_ID = /^[A-Za-z0-9_-]{16}$/
export const SHARED_FILE_ID = /^[0-9a-f]{32}$/

/** A picture or another file above this is left out of the link and said so on the page. */
export const MAX_SHARED_FILE_BYTES = 8 * 1024 * 1024
/** Everything one link holds. */
export const MAX_SHARE_BYTES = 64 * 1024 * 1024
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024
export const MAX_SHARED_PAGES = 500
export const MAX_SHARED_FILES = 1000

/** One change through a link, sealed, and how many may wait for the Mac that shares the page. */
export const MAX_EDIT_BYTES = 8 * 1024
export const MAX_WAITING_EDITS = 500

export const SHARE_PREFIX = '/s'
export const dataPath = (id: string, file?: string): string => `${SHARE_PREFIX}/data/${id}${file ? `/${file}` : ''}`
export const editsPath = (id: string): string => `${dataPath(id)}/edits`
