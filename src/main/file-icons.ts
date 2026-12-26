/**
 * The system's icon for a file, as the desktop shows it, as a PNG data URL. One per extension (folders
 * and apps apart), cached in memory and on disk under the settings folder.
 *
 * On macOS the icon is not asked of Electron: `app.getFileIcon` there hands back an image whose pixels
 * cannot be read (toPNG, toDataURL and friends trap the process on macOS 26+ with Electron 45). The
 * system draws it instead, through osascript and AppKit, into a PNG file that is then read like any other.
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, nativeImage, type NativeImage } from 'electron'

const run = promisify(execFile)
const PIXELS = 128
const memory = new Map<string, string | null>()
const pending = new Map<string, Promise<string | null>>()
let cacheDirectory: string | null = null

/** Where the PNGs land; set once at startup, beside the settings. */
export function setIconCacheDirectory(directory: string): void {
  cacheDirectory = join(directory, 'file-icons')
}

const JXA = `
ObjC.import('AppKit')
function run(argv) {
  const image = $.NSWorkspace.sharedWorkspace.iconForFile($(argv[0]))
  if (image.isNil()) return 'nil'
  const tiff = image.TIFFRepresentation
  if (tiff.isNil()) return 'no-tiff'
  const bitmaps = $.NSBitmapImageRep.imageRepsWithData(tiff)
  const wanted = Number(argv[2])
  let best = null
  let bestDelta = 1e9
  for (let i = 0; i < bitmaps.count; i++) {
    const rep = bitmaps.objectAtIndex(i)
    const delta = Math.abs(rep.pixelsWide - wanted)
    if (delta < bestDelta) { bestDelta = delta; best = rep }
  }
  if (!best) return 'no-bitmap'
  const png = best.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $())
  return png.writeToFileAtomically($(argv[1]), true) ? 'ok' : 'write-failed'
}
`

/** The cache key: folders and app bundles each one icon, anything else by its extension. */
export function iconKey(absolute: string, folder: boolean): string {
  const extension = extname(absolute).toLowerCase()
  if (folder) return extension === '.app' ? 'app' : 'folder'
  return extension ? `ext${extension.replace(/[^a-z0-9.]/g, '_')}` : 'none'
}

export async function fileIconDataUrl(absolute: string, folder: boolean): Promise<string | null> {
  const key = iconKey(absolute, folder)
  const known = memory.get(key)
  if (known !== undefined) return known
  const inFlight = pending.get(key)
  if (inFlight) return inFlight
  const work = renderIcon(absolute, key).then((url) => {
    memory.set(key, url)
    pending.delete(key)
    return url
  })
  pending.set(key, work)
  return work
}

/**
 * The icon for a drag out of the window, at once: the drag has to start while the button is still down, so
 * nothing here waits. The PNG is on disk by the time a tile is on screen (the list drew it); when it is not,
 * a plain grey square stands in, since macOS refuses a drag with an empty image.
 */
const dragIcons = new Map<string, NativeImage>()

export function fileDragIcon(absolute: string, folder: boolean): NativeImage {
  const key = iconKey(absolute, folder)
  const known = dragIcons.get(key)
  if (known) return known
  const file = cacheDirectory ? join(cacheDirectory, `${key}-${PIXELS}.png`) : null
  if (file && existsSync(file)) {
    try {
      const image = nativeImage.createFromPath(file)
      if (!image.isEmpty()) {
        const sized = image.resize({ width: 64, height: 64 })
        dragIcons.set(key, sized)
        return sized
      }
    } catch {
      // fall through
    }
  }
  return nativeImage.createFromBitmap(PLAIN_ICON, { width: 32, height: 32 })
}

/** 32×32 of flat grey, as a raw bitmap. */
const PLAIN_ICON = Buffer.alloc(32 * 32 * 4, 0xb0)

async function renderIcon(absolute: string, key: string): Promise<string | null> {
  if (process.platform !== 'darwin') {
    try {
      const image = await app.getFileIcon(absolute, { size: 'large' })
      return image.isEmpty() ? null : image.toDataURL()
    } catch {
      return null
    }
  }
  const file = await iconFile(absolute, key)
  if (!file) return null
  try {
    return `data:image/png;base64,${readFileSync(file).toString('base64')}`
  } catch {
    return null
  }
}

/** The PNG on disk for a key, drawn by the system when it is not there yet. macOS only. */
async function iconFile(absolute: string, key: string): Promise<string | null> {
  if (process.platform !== 'darwin' || !cacheDirectory) return null
  const target = join(cacheDirectory, `${key}-${PIXELS}.png`)
  if (existsSync(target)) return target
  try {
    mkdirSync(cacheDirectory, { recursive: true })
    const { stdout } = await run('osascript', ['-l', 'JavaScript', '-e', JXA, absolute, target, String(PIXELS)], { timeout: 15_000 })
    return stdout.trim() === 'ok' && existsSync(target) ? target : null
  } catch {
    return null
  }
}
