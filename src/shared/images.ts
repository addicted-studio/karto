const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'])

const MEDIA: Record<string, { kind: 'audio' | 'video' | 'pdf'; mime: string }> = {
  mp3: { kind: 'audio', mime: 'audio/mpeg' }, wav: { kind: 'audio', mime: 'audio/wav' }, m4a: { kind: 'audio', mime: 'audio/mp4' }, ogg: { kind: 'audio', mime: 'audio/ogg' }, flac: { kind: 'audio', mime: 'audio/flac' }, '3gp': { kind: 'audio', mime: 'audio/3gpp' }, opus: { kind: 'audio', mime: 'audio/ogg' },
  mp4: { kind: 'video', mime: 'video/mp4' }, webm: { kind: 'video', mime: 'video/webm' }, mov: { kind: 'video', mime: 'video/quicktime' }, mkv: { kind: 'video', mime: 'video/x-matroska' }, ogv: { kind: 'video', mime: 'video/ogg' },
  pdf: { kind: 'pdf', mime: 'application/pdf' },
}

/** Sound, film or a PDF that an embed names; null for anything else. */
export function mediaKind(raw: string): 'audio' | 'video' | 'pdf' | null {
  return MEDIA[extensionOf(raw)]?.kind ?? null
}

function extensionOf(raw: string): string {
  return /\.([a-z0-9]+)$/i.exec(((raw.split('|')[0] ?? '').split('#')[0] ?? '').trim())?.[1]?.toLowerCase() ?? ''
}

/** The size asked for after the pipe: `|300` or `|300x200`. Any other text there is a caption. */
export function embedSize(raw: string): { width: number; height: number | null } | null {
  const found = /\|\s*(\d{1,5})(?:x(\d{1,5}))?\s*$/.exec(raw)
  return found ? { width: Number(found[1]), height: found[2] ? Number(found[2]) : null } : null
}

export function imageEmbedPath(raw: string): string | null {
  const path = assetPath(raw)
  return path !== null && IMAGE_EXTENSIONS.has(extensionOf(path)) ? path : null
}

/** A picture, a sound, a film or a PDF, as a clean path. */
export function assetEmbedPath(raw: string): string | null {
  const path = assetPath(raw)
  return path !== null && (IMAGE_EXTENSIONS.has(extensionOf(path)) || MEDIA[extensionOf(path)]) ? path : null
}

function assetPath(raw: string): string | null {
  const cut = (raw.split('|')[0] ?? raw).replace(/\\$/, '')
  const path = (cut.split('#')[0] ?? cut).trim()
  if (path.length === 0 || path.includes('\0') || path.includes('\\')) return null
  const parts = path.split('/').filter((part) => part.length > 0 && part !== '.')
  if (parts.some((part) => part === '..')) return null
  const name = parts[parts.length - 1] ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return null
  return parts.join('/')
}

export function imageMime(relativePath: string): string {
  const extension = extensionOf(relativePath)
  const media = MEDIA[extension]
  if (media) return media.mime
  switch (extension) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'svg':
      return 'image/svg+xml'
    case 'bmp':
      return 'image/bmp'
    case 'avif':
      return 'image/avif'
    case 'ico':
      return 'image/x-icon'
    default:
      return 'image/png'
  }
}

let source: ((target: string) => string) | null = null

/** Where pictures come from when there is no Mac behind the page: the viewer of a shared link sets its own. */
export function setImageSource(next: (target: string) => string): void {
  source = next
}

export function vaultImageSrc(target: string, notePath: string): string {
  if (source) return source(target)
  const params = new URLSearchParams({ target, note: notePath })
  return `flow-asset://local/?${params.toString()}`
}
