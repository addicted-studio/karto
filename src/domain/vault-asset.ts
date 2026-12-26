import { lstatSync, realpathSync, type Stats } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { findVaultFile } from './canvas-file'
import { errorCode } from './fs-error'
import { markdownTarget } from './tags'
import { isSkippedDirectoryName } from './vault-ignore'
import { assetEmbedPath, imageMime } from '../shared/images'

export type AssetResolution =
  | { ok: true; absolute: string; mime: string; relativePath: string }
  | { ok: false; reason: 'missing' | 'denied' | 'outside' | 'not_image' }

export function resolveVaultImage(root: string, noteRelative: string, rawTarget: string): AssetResolution {
  // `../assets/map.png` is worked out from the note's folder.
  const relativeTarget = /^\.\.?\//.test(rawTarget.trim()) ? markdownTarget((rawTarget.split('|')[0] ?? '').trim(), noteRelative) : null
  const target = assetEmbedPath(relativeTarget ?? rawTarget)
  if (!target) return { ok: false, reason: 'not_image' }
  for (const relativePath of candidatePaths(noteRelative, target)) {
    const found = checkFile(root, relativePath)
    if (found.ok) return found
    if (found.reason === 'denied') return found
  }
  const match = findVaultFile(root, target, noteRelative)
  return match ? checkFile(root, match) : { ok: false, reason: 'missing' }
}

function candidatePaths(noteRelative: string, target: string): string[] {
  const paths = [target]
  const noteDir = noteRelative.includes('/') ? noteRelative.slice(0, noteRelative.lastIndexOf('/')) : ''
  if (noteDir.length > 0) paths.push(`${noteDir}/${target}`)
  return [...new Set(paths)]
}

function checkFile(root: string, relativePath: string): AssetResolution {
  const absolute = join(root, ...relativePath.split('/'))
  if (!staysInside(root, absolute)) return { ok: false, reason: 'outside' }
  let stat: Stats
  try {
    stat = lstatSync(absolute)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'denied' }
    return { ok: false, reason: 'missing' }
  }
  if (stat.isSymbolicLink()) {
    let real: string
    try {
      real = realpathSync(absolute)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'denied' }
      return { ok: false, reason: 'missing' }
    }
    if (!staysInside(root, real)) return { ok: false, reason: 'outside' }
    try {
      if (!lstatSync(real).isFile()) return { ok: false, reason: 'missing' }
    } catch (error) {
      const code = errorCode(error)
      if (code === 'EACCES' || code === 'EPERM') return { ok: false, reason: 'denied' }
      return { ok: false, reason: 'missing' }
    }
    const back = toVaultRelative(root, real)
    if (!back) return { ok: false, reason: 'outside' }
    return { ok: true, absolute: real, mime: imageMime(back), relativePath: back }
  }
  if (!stat.isFile()) return { ok: false, reason: 'missing' }
  return { ok: true, absolute, mime: imageMime(relativePath), relativePath }
}

function staysInside(root: string, absolute: string): boolean {
  const back = relative(root, absolute)
  return back.length > 0 && !back.startsWith('..') && !isAbsolute(back)
}

function toVaultRelative(root: string, absolute: string): string | null {
  const back = relative(root, absolute)
  if (back.startsWith('..') || isAbsolute(back)) return null
  const slash = back.split(sep).join('/')
  if (slash.split('/').some((part) => part === '..' || isSkippedDirectoryName(part))) return null
  return slash
}
