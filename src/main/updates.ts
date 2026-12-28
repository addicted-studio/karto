/**
 * Updates from karto.my. The app asks a few seconds after start and every six hours, downloads in the
 * background, and installs when it quits. It never restarts on its own. A failed background check is
 * silent: only a check the person asked for says that it failed.
 */

export type UpdateState = { kind: 'idle' } | { kind: 'checking' } | { kind: 'ready'; version: string }
export type UpdateAnswer = { kind: 'current' } | { kind: 'ready'; version: string } | { kind: 'failed' }

/** The part of electron-updater's autoUpdater used here. */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  logger: unknown
  checkForUpdates(): Promise<{ isUpdateAvailable: boolean; downloadPromise?: Promise<unknown> | null; updateInfo: { version: string } } | null>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface Updates {
  start(): void
  check(): Promise<UpdateAnswer>
  install(): void
}

const FIRST_CHECK_MS = 15_000
const CHECK_EVERY_MS = 6 * 60 * 60_000

export function updateMenuItem(state: UpdateState): { label: string; enabled: boolean; action: 'check' | 'install' } {
  if (state.kind === 'ready') return { label: `Restart to Update to ${state.version}…`, enabled: true, action: 'install' }
  if (state.kind === 'checking') return { label: 'Checking for Updates…', enabled: false, action: 'check' }
  return { label: 'Check for Updates…', enabled: true, action: 'check' }
}

/** What the window hears: a version, once, when it is downloaded. A later check does not make the notice blink. */
export function readyNotice(tell: (version: string) => void): { take(state: UpdateState): void; current(): string | null } {
  let version: string | null = null
  return {
    take(state) {
      if (state.kind !== 'ready' || state.version === version) return
      version = state.version
      tell(version)
    },
    current: () => version,
  }
}

export function createUpdates(updater: UpdaterLike, onState: (state: UpdateState) => void): Updates {
  updater.autoDownload = true
  updater.autoInstallOnAppQuit = true
  updater.logger = null
  // The same failure also rejects the check below; without a listener Node would treat it as uncaught.
  updater.on('error', (error) => console.warn('Karto: update check failed:', error.message))

  let ready: string | null = null
  let running: Promise<UpdateAnswer> | null = null

  const run = async (): Promise<UpdateAnswer> => {
    onState({ kind: 'checking' })
    try {
      const result = await updater.checkForUpdates()
      if (result?.isUpdateAvailable) {
        await result.downloadPromise
        ready = result.updateInfo.version
        return { kind: 'ready', version: ready }
      }
      return ready ? { kind: 'ready', version: ready } : { kind: 'current' }
    } catch {
      return ready ? { kind: 'ready', version: ready } : { kind: 'failed' }
    } finally {
      onState(ready ? { kind: 'ready', version: ready } : { kind: 'idle' })
    }
  }

  const check = (): Promise<UpdateAnswer> => {
    running ??= run().finally(() => { running = null })
    return running
  }

  return {
    check,
    start() {
      setTimeout(() => void check(), FIRST_CHECK_MS)
      setInterval(() => void check(), CHECK_EVERY_MS)
    },
    install() {
      if (ready) updater.quitAndInstall(false, true)
    },
  }
}
