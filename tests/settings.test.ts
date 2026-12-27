import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readLocalSettings, resolveSettingsDirectory, settingsFilePath, writeLocalSettings, writeTheme, writeVaultPath } from '../src/storage/settings'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('local settings', () => {
  it('keeps the saved folder outside the vault and reads it back', () => {
    const root = temporary()
    const vault = join(root, 'notes')
    const support = join(root, 'support')
    writeLocalSettings(support, { schema: 1, vaultPath: vault, onboardingDone: false, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 })
    expect(readLocalSettings(support)).toEqual({
      settings: { schema: 1, vaultPath: vault, onboardingDone: false, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 },
      readable: true,
    })
    expect(readFileSync(settingsFilePath(support), 'utf8')).toContain(vault)
    expect(existsSync(vault)).toBe(false)
  })

  it('keeps the theme beside the folder, and reads an older file as system', () => {
    const support = temporary()
    writeFileSync(settingsFilePath(support), JSON.stringify({ schema: 1, vaultPath: '/tmp/vault', onboardingDone: true }), 'utf8')
    expect(readLocalSettings(support).settings.theme).toBe('system')
    expect(writeTheme(support, 'dark')?.theme).toBe('dark')
    expect(readLocalSettings(support).settings).toEqual({ schema: 1, vaultPath: '/tmp/vault', onboardingDone: true, theme: 'dark', morningReminder: true, afternoonReminder: false, keepFree: 10 })
    // Changing the folder keeps the theme; a value that is not a theme makes the file unreadable rather than guessed.
    expect(writeVaultPath(support, '/tmp/other').theme).toBe('dark')
    writeFileSync(settingsFilePath(support), JSON.stringify({ schema: 1, vaultPath: '/tmp/vault', theme: 'sepia' }), 'utf8')
    expect(readLocalSettings(support).readable).toBe(false)
  })

  it('treats a missing file as no folder and a broken file as unreadable', () => {
    const support = temporary()
    expect(readLocalSettings(support)).toEqual({
      settings: { schema: 1, vaultPath: null, onboardingDone: false, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 },
      readable: true,
    })
    writeFileSync(settingsFilePath(support), '{', 'utf8')
    expect(readLocalSettings(support).readable).toBe(false)
    writeFileSync(settingsFilePath(support), JSON.stringify({ schema: 2, vaultPath: '/tmp/vault' }), 'utf8')
    expect(readLocalSettings(support)).toEqual({
      settings: { schema: 1, vaultPath: null, onboardingDone: false, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 },
      readable: false,
    })
  })

  it('treats an older settings file as already onboarded when a folder is saved', () => {
    const support = temporary()
    writeFileSync(settingsFilePath(support), JSON.stringify({ schema: 1, vaultPath: '/tmp/notes' }), 'utf8')
    expect(readLocalSettings(support).settings.onboardingDone).toBe(true)
    writeFileSync(settingsFilePath(support), JSON.stringify({ schema: 1, vaultPath: null }), 'utf8')
    expect(readLocalSettings(support).settings.onboardingDone).toBe(false)
  })

  it('resolves the override directory and otherwise uses Application Support', () => {
    expect(resolveSettingsDirectory({ FLOW_SETTINGS_DIR: '/tmp/flow-settings' }, 'linux', '/home/example')).toBe('/tmp/flow-settings')
    expect(resolveSettingsDirectory({}, 'darwin', '/Users/example')).toBe('/Users/example/Library/Application Support/Karto')
    expect(resolveSettingsDirectory({}, 'linux', '/home/example')).toBe('/home/example/.local/share/Karto')
  })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'flow-settings-'))
  directories.push(directory)
  return directory
}
