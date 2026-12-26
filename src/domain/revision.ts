import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readSync, type BigIntStats } from 'node:fs'

export interface FileRevision {
  mtimeNs: string
  size: number
  sha256: string
}

export function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function revisionFromStat(stat: BigIntStats, bytes: Buffer): FileRevision {
  return {
    mtimeNs: stat.mtimeNs.toString(),
    size: Number(stat.size),
    sha256: sha256(bytes),
  }
}

export function revisionsEqual(left: FileRevision, right: FileRevision): boolean {
  return left.mtimeNs === right.mtimeNs && left.size === right.size && left.sha256 === right.sha256
}

export function readFileRevision(filePath: string): { bytes: Buffer; revision: FileRevision } | null {
  let stat: BigIntStats
  try {
    stat = lstatSync(filePath, { bigint: true })
  } catch (error) {
    if (isEnoent(error)) return null
    throw error
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to read through a symlink: ${filePath}`)
  }
  if (!stat.isFile()) {
    throw new Error(`Not a file: ${filePath}`)
  }
  const bytes = readFileReadonly(filePath, Number(stat.size))
  return { bytes, revision: revisionFromStat(stat, bytes) }
}

function readFileReadonly(filePath: string, size: number): Buffer {
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset)
      if (read === 0) break
      offset += read
    }
    return offset === size ? buffer : buffer.subarray(0, offset)
  } finally {
    closeSync(fd)
  }
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ENOENT'
}
