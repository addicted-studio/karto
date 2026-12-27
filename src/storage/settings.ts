import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { errorCode } from '../domain/fs-error'
import { KEEP_FREE_CHOICES, KEEP_FREE_DEFAULT } from '../shared/machine'
import { appSupportRoot } from './paths'

export type ThemeChoice = 'system' | 'light' | 'dark'

export const THEME_CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark']

export function isThemeChoice(value: unknown): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark'
}

export interface LocalSettings {
  schema: 1
  vaultPath: string | null
  onboardingDone: boolean
  /** Light, dark, or follow the system. Absent in older files means system. */
  theme: ThemeChoice
  /** The morning "tasks for today" notice (on by default) and the afternoon "still open" one (off). */
  morningReminder: boolean
  afternoonReminder: boolean
  /** The share of the disk agents keep free, in percent; 0 is off. */
  keepFree: number
}

export function isKeepFree(value: unknown): value is number {
  return (KEEP_FREE_CHOICES as readonly unknown[]).includes(value)
}

const EMPTY_SETTINGS: LocalSettings = { schema: 1, vaultPath: null, onboardingDone: false, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: KEEP_FREE_DEFAULT }

export function settingsFilePath(directory: string): string {
  return join(directory, 'settings.json')
}

export function resolveSettingsDirectory(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const override = env.FLOW_SETTINGS_DIR
  if (typeof override === 'string' && override.trim().length > 0) {
    const trimmed = override.trim()
    return isAbsolute(trimmed) ? trimmed : resolve(trimmed)
  }
  return appSupportRoot(platform, home)
}

export function readLocalSettings(directory: string): { settings: LocalSettings; readable: boolean } {
  let raw: string
  try {
    raw = readFileSync(settingsFilePath(directory), 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { settings: EMPTY_SETTINGS, readable: true }
    return { settings: EMPTY_SETTINGS, readable: false }
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isLocalSettings(parsed)) return { settings: EMPTY_SETTINGS, readable: false }
    return {
      settings: {
        schema: 1,
        vaultPath: parsed.vaultPath,
        onboardingDone: typeof parsed.onboardingDone === 'boolean' ? parsed.onboardingDone : parsed.vaultPath !== null,
        theme: isThemeChoice(parsed.theme) ? parsed.theme : 'system',
        morningReminder: parsed.morningReminder !== false,
        afternoonReminder: parsed.afternoonReminder === true,
        keepFree: isKeepFree(parsed.keepFree) ? parsed.keepFree : KEEP_FREE_DEFAULT,
      },
      readable: true,
    }
  } catch {
    return { settings: EMPTY_SETTINGS, readable: false }
  }
}

export function writeLocalSettings(directory: string, settings: LocalSettings): void {
  mkdirSync(directory, { recursive: true })
  const target = settingsFilePath(directory)
  const temporary = join(directory, `.settings.${randomBytes(8).toString('hex')}.tmp`)
  const body = `${JSON.stringify(
    { schema: 1, vaultPath: settings.vaultPath, onboardingDone: settings.onboardingDone === true, theme: isThemeChoice(settings.theme) ? settings.theme : 'system', morningReminder: settings.morningReminder !== false, afternoonReminder: settings.afternoonReminder === true, keepFree: isKeepFree(settings.keepFree) ? settings.keepFree : KEEP_FREE_DEFAULT },
    null,
    2,
  )}\n`
  try {
    writeFileSync(temporary, body, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, target)
  } catch (error) {
    try {
      unlinkSync(temporary)
    } catch {
      // The temp file may already have been renamed, or it was never created.
    }
    throw error
  }
}

function isLocalSettings(value: unknown): value is LocalSettings & { onboardingDone?: boolean; theme?: unknown; morningReminder?: unknown; afternoonReminder?: unknown; keepFree?: unknown } {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (record.schema !== 1) return false
  if (record.onboardingDone !== undefined && typeof record.onboardingDone !== 'boolean') return false
  if (record.theme !== undefined && !isThemeChoice(record.theme)) return false
  if (record.morningReminder !== undefined && typeof record.morningReminder !== 'boolean') return false
  if (record.afternoonReminder !== undefined && typeof record.afternoonReminder !== 'boolean') return false
  if (record.vaultPath === null) return true
  return typeof record.vaultPath === 'string' && record.vaultPath.trim().length > 0
}

export function writeVaultPath(directory: string, vaultPath: string | null): LocalSettings {
  const current = readLocalSettings(directory)
  const settings: LocalSettings = {
    schema: 1,
    vaultPath,
    onboardingDone: current.readable ? current.settings.onboardingDone : false,
    theme: current.readable ? current.settings.theme : 'system',
    morningReminder: current.readable ? current.settings.morningReminder : true,
    afternoonReminder: current.readable ? current.settings.afternoonReminder : false,
    keepFree: current.readable ? current.settings.keepFree : KEEP_FREE_DEFAULT,
  }
  writeLocalSettings(directory, settings)
  return settings
}

export function writeReminders(directory: string, reminders: { morning: boolean; afternoon: boolean }): LocalSettings | null {
  const current = readLocalSettings(directory)
  if (!current.readable) return null
  const settings: LocalSettings = { ...current.settings, morningReminder: reminders.morning, afternoonReminder: reminders.afternoon }
  writeLocalSettings(directory, settings)
  return settings
}

export function writeKeepFree(directory: string, keepFree: number): void {
  const current = readLocalSettings(directory)
  if (current.readable) writeLocalSettings(directory, { ...current.settings, keepFree })
}

export function writeTheme(directory: string, theme: ThemeChoice): LocalSettings | null {
  const current = readLocalSettings(directory)
  if (!current.readable) return null
  const settings: LocalSettings = { ...current.settings, theme }
  writeLocalSettings(directory, settings)
  return settings
}

export function writeOnboardingDone(directory: string, done = true): LocalSettings | null {
  const current = readLocalSettings(directory)
  if (!current.readable) return null
  const settings: LocalSettings = { ...current.settings, onboardingDone: done }
  writeLocalSettings(directory, settings)
  return settings
}
