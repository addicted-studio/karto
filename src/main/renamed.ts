import { execFileSync } from 'node:child_process'
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * Karto was called Flow. What the old name left on this Mac moves once, at the first start: the app's own
 * folder, the notes folder when it was named Flow, the `.flow` folder inside it and `.flowignore`. A link
 * stays at each old place, so Daisy, agents set up before and notes that name the old paths keep working.
 */
export interface RenameReport { support: boolean; vault: string | null; dotFolder: boolean }

const isRealFolder = (path: string): boolean => {
  try {
    const stat = lstatSync(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

/** Moves a folder and leaves a link at the old place; never over something already at the new one. */
export function moveWithLink(from: string, to: string): boolean {
  // The Mac's disk ignores case, so "flow" and "Flow" are one place; a link already there means it moved.
  if (!isRealFolder(from) || existsSync(to)) return false
  renameSync(from, to)
  symlinkSync(to, from)
  return true
}

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Karto's earlier names that it still carries over: Flow. Bloom (28.11–03.12.2026) is left out on purpose: the move
 * from it is done, and the name is now Daisy's, so Karto never takes a folder or a Keychain entry called Bloom.
 */
export const OLD_NAMES = ['Flow'] as const

/** The notes folder's own move: Flow to Karto beside it, `.flow` to `.karto` and the ignore file inside. */
export function moveVault(vault: string): { path: string; moved: boolean; dotFolder: boolean } {
  let path = vault
  let moved = false
  if ((OLD_NAMES as readonly string[]).some((name) => name.toLowerCase() === basename(vault).toLowerCase()) && moveWithLink(vault, join(dirname(vault), 'Karto'))) {
    path = join(dirname(vault), 'Karto')
    moved = true
  }
  let dotFolder = false
  for (const name of OLD_NAMES) if (moveWithLink(join(path, `.${name.toLowerCase()}`), join(path, '.karto'))) dotFolder = true
  for (const name of OLD_NAMES) {
    const ignore = join(path, `.${name.toLowerCase()}ignore`)
    if (existsSync(ignore) && !existsSync(join(path, '.kartoignore'))) renameSync(ignore, join(path, '.kartoignore'))
  }
  // The folder's history is a git repository that names its work tree by full path.
  const gitConfig = join(path, '.karto', 'history.git', 'config')
  if (moved && existsSync(gitConfig)) {
    const text = readFileSync(gitConfig, 'utf8')
    const next = text.split('\n').map((line) => (/^\s*worktree\s*=/.test(line) && line.split('=').slice(1).join('=').trim() === vault ? line.replace(vault, path) : line)).join('\n')
    if (next !== text) writeFileSync(gitConfig, next)
  }
  return { path, moved, dotFolder }
}

const keyOf = (vault: string, length: number): string => createHash('sha256').update(vault).digest('hex').slice(0, length)

const readObject = (path: string): Record<string, unknown> | null => readJson(path)

/**
 * Karto keeps some of a notes folder's own records beside its settings, named after the folder's path: who wrote
 * each version of a note, the stored versions themselves, what happened to tasks outside Karto, the search index.
 * When the folder moved from ~/Flow to ~/Karto those started afresh under the new name; this puts the old ones
 * back with them, once, and drops the old index, which is built again.
 */
export function carryVaultRecords(support: string, from: string, to: string): boolean {
  if (from === to) return false
  let carried = false
  const authorsOld = join(support, 'authors', `${keyOf(from, 16)}.jsonl`)
  const authorsNew = join(support, 'authors', `${keyOf(to, 16)}.jsonl`)
  if (existsSync(authorsOld)) {
    const older = readFileSync(authorsOld, 'utf8')
    const newer = existsSync(authorsNew) ? readFileSync(authorsNew, 'utf8') : ''
    writeFileSync(authorsNew, `${older.trimEnd()}${older.trim() && newer.trim() ? '\n' : ''}${newer}`.replace(/^\n+/, ''))
    rmSync(authorsOld)
    carried = true
  }
  const versionsOld = join(support, 'file-versions', keyOf(from, 16))
  const versionsNew = join(support, 'file-versions', keyOf(to, 16))
  if (isRealFolder(versionsOld)) {
    if (!existsSync(versionsNew)) renameSync(versionsOld, versionsNew)
    else {
      for (const note of readdirSync(versionsOld)) {
        const there = join(versionsNew, note)
        if (!existsSync(there)) { renameSync(join(versionsOld, note), there); continue }
        for (const version of readdirSync(join(versionsOld, note))) {
          if (!existsSync(join(there, version))) renameSync(join(versionsOld, note, version), join(there, version))
        }
      }
      rmSync(versionsOld, { recursive: true, force: true })
    }
    carried = true
  }
  const activityOld = join(support, 'task-activity', `${keyOf(from, 16)}.json`)
  const activityNew = join(support, 'task-activity', `${keyOf(to, 16)}.json`)
  if (existsSync(activityOld)) {
    const older = readObject(activityOld) as { seen?: Record<string, unknown>; log?: Record<string, Array<{ stamp: string }>> } | null
    const newer = (existsSync(activityNew) ? readObject(activityNew) : null) as typeof older
    if (older) {
      const log: Record<string, Array<{ stamp: string }>> = { ...(older.log ?? {}) }
      for (const [task, entries] of Object.entries(newer?.log ?? {})) {
        const seen = new Set((log[task] ?? []).map((entry) => JSON.stringify(entry)))
        log[task] = [...(log[task] ?? []), ...entries.filter((entry) => !seen.has(JSON.stringify(entry)))].sort((a, b) => a.stamp.localeCompare(b.stamp)).slice(-30)
      }
      writeFileSync(activityNew, JSON.stringify({ seen: { ...(older.seen ?? {}), ...(newer?.seen ?? {}) }, log }))
    }
    rmSync(activityOld)
    carried = true
  }
  const indexOld = join(support, 'indexes', keyOf(from, 32))
  if (existsSync(indexOld)) { rmSync(indexOld, { recursive: true, force: true }); carried = true }
  return carried
}

/** Everything at once, before anything opens the folders: the app's folder, then the notes folder it names. */
export function renameFromOldNames(appSupport: string): RenameReport {
  let support = false
  for (const name of OLD_NAMES) if (moveWithLink(join(appSupport, name), join(appSupport, 'Karto'))) support = true
  const root = [join(appSupport, 'Karto'), ...OLD_NAMES.map((name) => join(appSupport, name))].find((path) => existsSync(join(path, 'settings.json'))) ?? join(appSupport, 'Karto')
  const settingsFile = join(root, 'settings.json')
  const settings = readJson(settingsFile)
  const vault = settings && typeof settings.vaultPath === 'string' && settings.vaultPath.length > 0 ? settings.vaultPath : null
  if (!vault || !existsSync(vault)) return { support, vault: null, dotFolder: false }
  const result = moveVault(vault)
  // The folder's own records follow it, also when it moved at an earlier start, before they were carried.
  for (const name of OLD_NAMES) {
    const old = join(dirname(result.path), name)
    if (basename(result.path) === 'Karto' && (old === vault || (lstatSync(old, { throwIfNoEntry: false })?.isSymbolicLink() && realpathSync(old) === realpathSync(result.path)))) carryVaultRecords(root, old, result.path)
  }
  if (result.moved) {
    writeFileSync(settingsFile, `${JSON.stringify({ ...settings, vaultPath: result.path }, null, 2)}\n`)
    const syncFile = join(root, 'sync.json')
    const sync = readJson(syncFile)
    if (sync && sync.root === vault) writeFileSync(syncFile, `${JSON.stringify({ ...sync, root: result.path }, null, 2)}\n`)
  }
  return { support, vault: result.moved ? result.path : null, dotFolder: result.dotFolder }
}

/** The old Keychain key of Electron's safeStorage; asking for it shows the Mac's own prompt once. */
export function oldKeychainPassword(name: string, run: typeof execFileSync = execFileSync): string | null {
  try {
    const password = String(run('/usr/bin/security', ['find-generic-password', '-w', '-s', `${name} Safe Storage`, '-a', `${name} Key`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).trim()
    return password.length > 0 ? password : null
  } catch {
    return null
  }
}

/** Opens what Electron's safeStorage sealed on macOS (Chromium's "v10"), given that Keychain password. */
export function openSealed(sealed: Buffer, password: string): string | null {
  if (sealed.subarray(0, 3).toString('latin1') !== 'v10') return null
  try {
    const decipher = createDecipheriv('aes-128-cbc', pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1'), Buffer.alloc(16, 0x20))
    return Buffer.concat([decipher.update(sealed.subarray(3)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/** Seals again, with the new key, each sealed file the new key cannot open; the old key is asked for once, only if needed. */
export function resealFiles(files: string[], sealer: { seal(plain: string): Buffer; open(sealed: Buffer): string }, oldPassword: () => string | null): { moved: number; left: number } {
  const stale = files.filter((file) => {
    if (!existsSync(file)) return false
    try {
      sealer.open(readFileSync(file))
      return false
    } catch {
      return true
    }
  })
  if (stale.length === 0) return { moved: 0, left: 0 }
  const password = oldPassword()
  let moved = 0
  for (const file of stale) {
    const plain = password ? openSealed(readFileSync(file), password) : null
    if (plain === null) continue
    writeFileSync(file, sealer.seal(plain), { mode: 0o600 })
    moved += 1
  }
  return { moved, left: stale.length - moved }
}
