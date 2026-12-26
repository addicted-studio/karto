/**
 * A PDF of the folder, read in parts for the viewer. The path goes through the same checks as a note's: inside the
 * folder, never through a symbolic link, not in the folders Karto leaves alone.
 */
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { errorCode } from './fs-error'
import { isPdfPath, type PdfProblem } from './pdf-link'
import { isIcloudPlaceholderName, looksEvicted, resolveVaultRelative } from './vault-tree'

/** The most that is read at once. */
export const PDF_PART_BYTES = 1024 * 1024

export interface PdfFile {
  size: number
  /** Changes when the file does: a part of another file is never mixed in. */
  stamp: string
}

export class PdfFileError extends Error {
  constructor(readonly problem: PdfProblem) {
    super(problem)
    this.name = 'PdfFileError'
  }
}

async function checkedPath(root: string, relativePath: string): Promise<string> {
  if (!isPdfPath(relativePath)) throw new PdfFileError('not_pdf')
  const absolute = resolveVaultRelative(root, relativePath)
  const segments = relativePath.replace(/\\/g, '/').split('/').filter((segment) => segment.length > 0 && segment !== '.')
  // A folder on the way may be a link out of the vault too.
  for (let count = 1; count <= segments.length; count += 1) {
    const stat = await lstat(resolveVaultRelative(root, segments.slice(0, count).join('/')))
    if (stat.isSymbolicLink()) throw new PdfFileError('link')
    if (count < segments.length) continue
    if (!stat.isFile()) throw new PdfFileError('not_pdf')
    if (isIcloudPlaceholderName(relativePath) || looksEvicted(stat)) throw new PdfFileError('icloud')
  }
  return absolute
}

function known(error: unknown): unknown {
  const code = errorCode(error)
  if (code === 'ENOENT' || code === 'ENOTDIR') return new PdfFileError('missing')
  if (code === 'EACCES' || code === 'EPERM') return new PdfFileError('denied')
  if (code === 'ELOOP') return new PdfFileError('link')
  return error
}

async function withPdf<T>(root: string, relativePath: string, run: (handle: Awaited<ReturnType<typeof open>>, file: PdfFile) => Promise<T>): Promise<T> {
  try {
    const absolute = await checkedPath(root, relativePath)
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat({ bigint: true })
      if (!stat.isFile()) throw new PdfFileError('not_pdf')
      return await run(handle, { size: Number(stat.size), stamp: `${stat.mtimeNs}-${stat.size}-${stat.ino}` })
    } finally {
      await handle.close()
    }
  } catch (error) {
    throw known(error)
  }
}

export function statPdf(root: string, relativePath: string): Promise<PdfFile> {
  return withPdf(root, relativePath, async (_handle, file) => file)
}

/** The bytes from `start` up to `end`, at most one part. */
export function readPdfPart(root: string, relativePath: string, start: number, end: number, stamp: string): Promise<Uint8Array> {
  return withPdf(root, relativePath, async (handle, file) => {
    if (file.stamp !== stamp) throw new PdfFileError('changed')
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || start >= file.size) throw new PdfFileError('error')
    const length = Math.min(end, file.size, start + PDF_PART_BYTES) - start
    const bytes = new Uint8Array(length)
    let offset = 0
    while (offset < length) {
      const { bytesRead } = await handle.read(bytes, offset, length - offset, start + offset)
      if (bytesRead === 0) throw new PdfFileError('changed')
      offset += bytesRead
    }
    return bytes
  })
}
