import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, dialog } from 'electron'

/**
 * One Karto at a time. macOS keeps a second launch of the same copy away by itself, but an app opened from the
 * disk image and the one in Applications are two apps to it, both writing to the same folder.
 */

/** …/Karto.app/Contents/MacOS/Karto → …/Karto.app */
export const bundleOf = (executable: string): string => dirname(dirname(dirname(executable)))

/** A disk image, or the read-only place macOS runs a fresh download from. An external disk is neither. */
export function isReadOnlyPlace(path: string, access: (path: string, mode: number) => void = accessSync): boolean {
  try {
    access(path, constants.W_OK)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EROFS'
  }
}

/** True when `installed` is the same version as `mine` or a later one. */
export function isCurrent(installed: string | null, mine: string): boolean {
  if (!installed || !/^\d+(\.\d+)*$/.test(installed)) return false
  const left = installed.split('.').map(Number)
  const right = mine.split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const step = (left[index] ?? 0) - (right[index] ?? 0)
    if (step !== 0) return step > 0
  }
  return true
}

const INSTALLED = '/Applications/Karto.app'

function installedVersion(): string | null {
  try {
    return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(INSTALLED, 'Contents', 'Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/** Opens the copy in Applications, in front, once this one is gone, so there are never two. */
function openWhenGone(): ChildProcess {
  const child = spawn('/bin/sh', ['-c', 'while /bin/kill -0 "$0" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open "$1"', String(process.pid), INSTALLED], { detached: true, stdio: 'ignore' })
  child.unref()
  return child
}

/** Karto does not run from the disk image: updates cannot install there. It moves to Applications and opens from there. */
export async function leaveDiskImage(): Promise<void> {
  if (isCurrent(installedVersion(), app.getVersion())) {
    openWhenGone()
    app.exit(0)
    return
  }
  app.focus({ steal: true })
  const answer = await dialog.showMessageBox({
    type: 'info',
    message: 'Move Karto to Applications?',
    detail: 'It opens and updates from there',
    buttons: ['Move to Applications', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  })
  if (answer.response === 0) {
    // On success this process quits and Electron opens the moved copy, but behind other windows; ours brings it forward.
    const opener = openWhenGone()
    try {
      if (app.moveToApplicationsFolder()) return
    } catch (error) {
      console.error('Karto could not move to Applications', error)
    }
    opener.kill()
    await dialog.showMessageBox({ type: 'warning', message: 'Karto could not be moved', detail: 'Drag it to Applications in Finder, then open it there', buttons: ['Quit'] })
  }
  app.exit(0)
}
