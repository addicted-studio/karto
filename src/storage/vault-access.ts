import { lstat, readdir, realpath } from 'node:fs/promises'
import { basename, isAbsolute, normalize, resolve, sep } from 'node:path'
import { errorCode, errorMessage } from '../domain/fs-error'
import type { VaultState } from '../shared/ipc'

export interface VaultInspection {
  state: Exclude<VaultState, 'none'>
  path: string
  name: string
  message: string | null
}

export function canonicalVaultChoice(input: string): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) {
    throw new Error('Folder path is empty')
  }
  const absolute = isAbsolute(trimmed) ? normalize(trimmed) : resolve(trimmed)
  if (absolute.length > 1 && (absolute.endsWith(sep) || absolute.endsWith('/'))) {
    return absolute.replace(/[\\/]+$/, '')
  }
  return absolute
}

export async function inspectVaultPath(vaultPath: string): Promise<VaultInspection> {
  const name = basename(vaultPath) || vaultPath
  try {
    const stat = await lstat(vaultPath)
    if (stat.isSymbolicLink()) {
      let target: string
      try {
        target = await realpath(vaultPath)
      } catch (error) {
        return fromError(vaultPath, name, error)
      }
      const targetStat = await lstat(target)
      if (!targetStat.isDirectory()) {
        return { state: 'not_directory', path: vaultPath, name, message: null }
      }
      await readdir(target)
      return { state: 'ready', path: vaultPath, name, message: null }
    }
    if (!stat.isDirectory()) {
      return { state: 'not_directory', path: vaultPath, name, message: null }
    }
    await readdir(vaultPath)
    return { state: 'ready', path: vaultPath, name, message: null }
  } catch (error) {
    return fromError(vaultPath, name, error)
  }
}

function fromError(path: string, name: string, error: unknown): VaultInspection {
  const code = errorCode(error)
  if (code === 'ENOENT' || code === 'EIO' || code === 'ENXIO') {
    return {
      state: 'missing',
      path,
      name,
      message: 'This folder is no longer available. It may have been moved or deleted. If it is on an external drive, connect the drive and try again',
    }
  }
  if (code === 'EACCES' || code === 'EPERM') return { state: 'denied', path, name, message: null }
  if (code === 'ENOTDIR') return { state: 'not_directory', path, name, message: null }
  return { state: 'error', path, name, message: errorMessage(error) }
}
