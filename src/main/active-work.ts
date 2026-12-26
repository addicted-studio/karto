import { existsSync } from 'node:fs'
import { readVaultId } from '../domain/flow-store'
import { readHelpers } from '../domain/helpers'
import type { ActiveWork } from '../domain/lifecycle'
import { openRunStore, runsDatabasePath } from '../runs/database'
import { readLocalSettings } from '../storage/settings'
import { isLocalWork } from '../shared/runs'

export interface ActiveWorkHit extends ActiveWork {
  vaultRoot: string
}

export function findActiveWork(settingsDirectory: string): ActiveWorkHit | null {
  const read = readLocalSettings(settingsDirectory)
  if (!read.readable || !read.settings.vaultPath) return null
  const vaultRoot = read.settings.vaultPath
  const vaultId = readVaultId(vaultRoot)
  if (!vaultId) return null
  const database = runsDatabasePath(settingsDirectory, vaultId)
  if (!existsSync(database)) return null
  const store = openRunStore(database)
  try {
    // Queued runs wait for the next launch, and a run handed to a cloud bot goes on without Karto.
    const run = store.openRuns().find((item) => isLocalWork(item.status))
    if (!run) return null
    const helper = readHelpers(vaultRoot).helpers.find((item) => item.id === run.helperId)
    return {
      runId: run.id,
      helperName: helper?.name && helper.name.trim().length > 0 ? helper.name : 'An agent',
      taskTitle: run.taskTitle.trim().length > 0 ? run.taskTitle : 'a task',
      vaultRoot,
    }
  } finally {
    store.close()
  }
}
