import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readVaultId } from './flow-store'
import { errorCode } from './fs-error'
import { sha256 } from './revision'

export interface StoredVersion {
  id: string
  mtimeNs: string
  bytes: number
  savedAtMs: number
  root: string
}

export function noteBackupRoot(supportDirectory: string, vaultRoot: string): string {
  return join(supportDirectory, 'file-versions', sha256(Buffer.from(vaultRoot)).slice(0, 16))
}

export function listStoredVersions(supportDirectory: string, vaultRoot: string, absolutePath: string): StoredVersion[] {
  const versions: StoredVersion[] = []
  for (const directory of versionFolders(supportDirectory, vaultRoot, absolutePath)) {
    let names: string[]
    try {
      names = readdirSync(directory)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue
      continue
    }
    for (const name of names) {
      if (!isVersionName(name)) continue
      const absolute = join(directory, name)
      try {
        const stat = lstatSync(absolute)
        if (stat.isSymbolicLink() || !stat.isFile()) continue
        versions.push({
          id: name,
          mtimeNs: name.slice(0, name.indexOf('-')),
          bytes: stat.size,
          savedAtMs: stat.mtimeMs,
          root: directory,
        })
      } catch {
        // A version that cannot be stated is skipped. The note itself is untouched.
      }
    }
  }
  versions.sort((left, right) => compareNs(right.mtimeNs, left.mtimeNs))
  return versions
}

export function readStoredVersion(
  supportDirectory: string,
  vaultRoot: string,
  absolutePath: string,
  versionId: string,
): Buffer | null {
  if (!isVersionName(versionId)) return null
  for (const directory of versionFolders(supportDirectory, vaultRoot, absolutePath)) {
    const absolute = join(directory, versionId)
    try {
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink() || !stat.isFile()) continue
      return readFileSync(absolute)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue
    }
  }
  return null
}

/** Where the copies kept of one file are, newest place first. */
export function versionFolders(supportDirectory: string, vaultRoot: string, absolutePath: string): string[] {
  const folder = sha256(Buffer.from(absolutePath)).slice(0, 16)
  const folders = [join(noteBackupRoot(supportDirectory, vaultRoot), folder)]
  const vaultId = readVaultId(vaultRoot)
  if (vaultId) folders.push(join(supportDirectory, 'vaults', vaultId, 'versions', folder))
  return folders
}

function isVersionName(name: string): boolean {
  return /^[0-9]+-[^/\\]+$/.test(name) && !name.includes('..')
}

function compareNs(left: string, right: string): number {
  if (left.length !== right.length) return left.length - right.length
  return left < right ? -1 : left > right ? 1 : 0
}
