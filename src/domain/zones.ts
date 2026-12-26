import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import ignore, { type Ignore } from 'ignore'
import { resolveVaultRelative, VaultPathError } from './vault-tree'
import { seesWholeFolder, type HelperZone } from '../shared/helpers'

export type ZoneCheck = { ok: true; path: string; absolute: string } | { ok: false; message: string }

export interface ZoneGuard {
  /** Checks one path against the zone and .kartoignore. Refusals say why, so an agent does not mistake them for an empty result. */
  check: (relativePath: string) => ZoneCheck
  /** Whether a path from the index may be shown at all. Search results are filtered with this. */
  visible: (relativePath: string) => boolean
  folders: readonly string[]
}

/** macOS and Windows disks are case-insensitive by default, so zone folders compare that way there. */
const CASE_INSENSITIVE = process.platform === 'darwin' || process.platform === 'win32'

/** Normalizes a vault-relative path the way the zone compares it: NFC, forward slashes, no empty or `.` parts. */
export function normalizeRelative(path: string): string {
  return path.normalize('NFC').replace(/\\/g, '/').split('/').filter((part) => part.length > 0 && part !== '.').join('/')
}

export function readFlowIgnore(vaultRoot: string): Ignore {
  const rules = ignore()
  // Karto's own data is never handed to an agent, whatever the file says.
  // The links left where Flow's folder and file were are hidden the same way.
  rules.add(['.karto/', '.kartoignore', '.flow', '.flow/', '.flowignore'])
  const file = ['.kartoignore', '.flowignore'].map((name) => join(vaultRoot, name)).find((path) => existsSync(path)) ?? join(vaultRoot, '.kartoignore')
  if (existsSync(file)) {
    try {
      rules.add(readFileSync(file, 'utf8'))
    } catch {
      // An unreadable .kartoignore hides nothing extra; the zone still applies.
    }
  }
  return rules
}

export function zoneGuard(vaultRoot: string, zone: HelperZone): ZoneGuard {
  const rules = readFlowIgnore(vaultRoot)
  const whole = seesWholeFolder(zone.folders)
  const folders = zone.folders.map(normalizeRelative).filter((folder) => folder.length > 0)
  let realVault: string
  try {
    realVault = realpathSync(vaultRoot)
  } catch {
    realVault = vaultRoot
  }
  const inFolders = (path: string): boolean => {
    // The whole folder is the user's notes; hidden folders at its top (.git, .obsidian) and .env files are not.
    if (whole && path.length > 0 && !path.startsWith('.')) return true
    const subject = CASE_INSENSITIVE ? path.toLowerCase() : path
    return folders.some((folder) => {
      const root = CASE_INSENSITIVE ? folder.toLowerCase() : folder
      return subject === root || subject.startsWith(`${root}/`)
    })
  }
  const ignored = (path: string): boolean => path.length > 0 && rules.ignores(path)
  const visible = (relativePath: string): boolean => {
    const path = normalizeRelative(relativePath)
    return path.length > 0 && inFolders(path) && !ignored(path)
  }
  const check = (relativePath: string): ZoneCheck => {
    if (typeof relativePath !== 'string' || relativePath.trim().length === 0) return { ok: false, message: 'Give a path inside the vault' }
    const path = normalizeRelative(relativePath)
    let absolute: string
    try {
      absolute = resolveVaultRelative(vaultRoot, path)
    } catch (error) {
      return { ok: false, message: error instanceof VaultPathError ? error.message : 'That path is not valid' }
    }
    if (folders.length === 0 && !whole) return { ok: false, message: 'This connection’s zone has no folders. Ask the user to add one in Karto' }
    if (!inFolders(path)) return { ok: false, message: `${path} is outside this connection’s zone (${whole ? 'hidden files are never in it' : folders.join(', ')})` }
    if (ignored(path)) return { ok: false, message: `${path} is hidden from agents by .kartoignore` }
    // A symlink can point out of the zone. The real target has to pass the same checks.
    const real = realTarget(absolute)
    if (real) {
      const back = relative(realVault, real)
      if (back.startsWith('..') || isAbsolute(back)) return { ok: false, message: `${path} leads outside the vault` }
      const realPath = normalizeRelative(back)
      if (realPath !== path && (!inFolders(realPath) || ignored(realPath))) {
        return { ok: false, message: `${path} leads outside this connection’s zone` }
      }
    }
    return { ok: true, path, absolute }
  }
  return { check, visible, folders }
}

/** The real path of a file, or of its nearest existing folder for a file that does not exist yet. */
function realTarget(absolute: string): string | null {
  let current = absolute
  const missing: string[] = []
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = realpathSync(current)
      return missing.length === 0 ? real : join(real, ...missing.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      missing.push(current.slice(parent.length + 1))
      current = parent
    }
  }
  return null
}
