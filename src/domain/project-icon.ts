/**
 * A project's icon: one emoji, or a small image kept in `.karto/icons/`. Pure rules; the main process copies
 * the file and the renderer draws it.
 */

export const ICON_MAX_BYTES = 512 * 1024

export const ICON_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'] as const

export const ICON_RULES = 'PNG, JPEG, GIF, WebP, or SVG up to 512 KB. A square image looks best; Karto shows it at 18 to 28 px'

/** One emoji and nothing else: a single grapheme that contains a pictographic character. */
export function isSingleEmoji(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 16) return false
  const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
  const graphemes = segmenter ? [...segmenter.segment(trimmed)].length : [...trimmed].length
  if (graphemes !== 1) return false
  return /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(trimmed)
}

export function iconExtension(fileName: string): (typeof ICON_EXTENSIONS)[number] | null {
  const dot = fileName.lastIndexOf('.')
  if (dot <= 0) return null
  const extension = fileName.slice(dot + 1).toLowerCase()
  return (ICON_EXTENSIONS as readonly string[]).includes(extension) ? extension as (typeof ICON_EXTENSIONS)[number] : null
}

/** Why a file cannot be a project icon, or null when it can. */
export function iconFileProblem(input: { name: string; bytes: number }): string | null {
  if (!iconExtension(input.name)) return `${input.name} is not an image Karto can use. ${ICON_RULES}`
  if (input.bytes > ICON_MAX_BYTES) return `${input.name} is ${Math.round(input.bytes / 1024)} KB. ${ICON_RULES}`
  if (input.bytes === 0) return `${input.name} is empty`
  return null
}

/** The name an icon file takes inside `.karto/icons/`: the project id and the original extension. */
export function iconFileName(projectId: string, sourceName: string): string | null {
  const extension = iconExtension(sourceName)
  if (!extension) return null
  return `${projectId}.${extension}`
}

/** A stored icon file name is only ever `<project id>.<extension>`; anything else is refused. */
export function isIconFileName(value: string, projectId: string): boolean {
  const extension = iconExtension(value)
  return extension !== null && value === `${projectId}.${extension}`
}

export function iconMime(fileName: string): string {
  switch (iconExtension(fileName)) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'svg':
      return 'image/svg+xml'
    default:
      return 'image/png'
  }
}
