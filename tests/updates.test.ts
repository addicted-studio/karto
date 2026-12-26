import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { createUpdates, updateMenuItem, type UpdaterLike, type UpdateState } from '../src/main/updates'
import { FLOW_VERSION } from '../src/shared/version'

function setup(check: UpdaterLike['checkForUpdates']) {
  const updater = { autoDownload: false, autoInstallOnAppQuit: false, logger: console, checkForUpdates: vi.fn(check), quitAndInstall: vi.fn(), on: vi.fn() }
  const states: UpdateState[] = []
  return { updater, states, updates: createUpdates(updater, (state) => states.push(state)) }
}

describe('updates', () => {
  it('says the app is current and does not restart it', async () => {
    const { updates, updater, states } = setup(async () => ({ isUpdateAvailable: false, updateInfo: { version: '0.4.0' } }))
    expect(await updates.check()).toEqual({ kind: 'current' })
    updates.install()
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(states).toEqual([{ kind: 'checking' }, { kind: 'idle' }])
  })

  it('is ready only after the download, and stays ready when a later check fails', async () => {
    let finish: () => void = () => undefined
    const download = new Promise<void>((resolve) => { finish = resolve })
    const { updates, updater, states } = setup(async () => ({ isUpdateAvailable: true, downloadPromise: download, updateInfo: { version: '0.5.0' } }))
    const answer = updates.check()
    await Promise.resolve()
    expect(states).toEqual([{ kind: 'checking' }])
    finish()
    expect(await answer).toEqual({ kind: 'ready', version: '0.5.0' })
    updater.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
    expect(await updates.check()).toEqual({ kind: 'ready', version: '0.5.0' })
    updates.install()
    expect(updater.quitAndInstall).toHaveBeenCalledOnce()
  })

  it('reports a failed check and a failed download, and runs one check at a time', async () => {
    const offline = setup(async () => { throw new Error('offline') })
    expect(await offline.updates.check()).toEqual({ kind: 'failed' })
    const broken = setup(async () => ({ isUpdateAvailable: true, downloadPromise: Promise.reject(new Error('sha512 mismatch')), updateInfo: { version: '0.5.0' } }))
    const both = await Promise.all([broken.updates.check(), broken.updates.check()])
    expect(both).toEqual([{ kind: 'failed' }, { kind: 'failed' }])
    expect(broken.updater.checkForUpdates).toHaveBeenCalledOnce()
    broken.updates.install()
    expect(broken.updater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('names the menu row by what it does', () => {
    expect(updateMenuItem({ kind: 'idle' })).toEqual({ label: 'Check for Updates…', enabled: true, action: 'check' })
    expect(updateMenuItem({ kind: 'checking' }).enabled).toBe(false)
    expect(updateMenuItem({ kind: 'ready', version: '0.5.0' }).action).toBe('install')
  })

  it('compares against the version the app shows', () => {
    expect(JSON.parse(readFileSync('package.json', 'utf8')).version).toBe(FLOW_VERSION)
  })
})
