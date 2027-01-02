/**
 * Whether Karto offers what needs a Karto server: sync, and Claude on the web and phone. The beta does not.
 * They show where they are already set up, and where the support folder has online.json with {"enabled": true}.
 * To offer them to everyone, change OFFERED_TO_EVERYONE.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSyncSettings } from './sync-settings'

const OFFERED_TO_EVERYONE = false

/** Whether Karto offers pages shared by a link. To hide them again where sync is not set up, answer onlineOffered(directory). */
export function shareOffered(_directory: string): boolean {
  return true
}

export function onlineOffered(directory: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (OFFERED_TO_EVERYONE || env.FLOW_E2E === '1') return true
  if (readSyncSettings(directory) || existsSync(join(directory, 'relay.json'))) return true
  try {
    return (JSON.parse(readFileSync(join(directory, 'online.json'), 'utf8')) as { enabled?: unknown } | null)?.enabled === true
  } catch {
    return false
  }
}
