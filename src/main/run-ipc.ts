import { BrowserWindow, ipcMain, shell } from 'electron'
import { scanVault } from '../domain/vault-scan'
import { createHelper, deleteHelper, loadWorkspace, updateHelper } from '../domain/workspace'
import { buildActivity } from '../agents/activity'
import {
  acceptProposal,
  activityRuns,
  answerRun,
  attachResult,
  getRunDetail,
  interruptRun,
  leaveRun,
  recoverRuns,
  rejectProposal,
  startStoredRun,
} from './run-bridge'
import { readLocalSettings } from '../storage/settings'
import { shellPathReady } from './shell-path'
import { clearClaudeKey, claudeKeyStatus, readClaudeKey, saveClaudeKey } from './claude-key'
import { clearGrokWebhook, grokWebhookStatus, readGrokWebhook, saveGrokWebhook } from './grok-webhook'
import { IPC } from '../shared/ipc'
import type { HelperInput } from '../shared/helpers'
import { isConnectionKind, isZoneMode } from '../shared/helpers'
import type { ActivitySnapshot } from '../shared/runs'
import type { WorkspaceSnapshot } from '../shared/workspace'
import type { RunDeps } from '../agents/run-types'

/** Registers the run handlers. Returns a function that lets the queue start whatever now has room. */
export function registerRunIpc(settingsDirectory: string): () => void {
  const notify = (): void => {
    // Whatever changed here (a helper, a run) shows at once, not when the kept names run out.
    activityNamesKept = null
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(IPC.runsChanged)
  }
  const deps = () => {
    const settings = readLocalSettings(settingsDirectory)
    const vaultRoot = settings.settings.vaultPath
    if (!settings.readable || !vaultRoot) return null
    return {
      vaultRoot,
      supportDirectory: settingsDirectory,
      onUpdate: notify,
      claudeApiKey: () => readClaudeKey(settingsDirectory),
      grokWebhook: (helperId: string) => readGrokWebhook(settingsDirectory, helperId),
    }
  }

  ipcMain.handle(IPC.createHelper, (_event, input: unknown) => {
    const parsed = parseHelper(input)
    const ready = deps()
    if (!parsed || !ready) return { ok: false, code: 'invalid', message: 'That agent could not be read', workspace: null }
    return createHelper(ready, parsed)
  })
  ipcMain.handle(IPC.updateHelper, (_event, id: unknown, input: unknown) => {
    const parsed = parseHelper(input)
    const ready = deps()
    if (typeof id !== 'string' || !parsed || !ready) return { ok: false, code: 'invalid', message: 'That agent could not be read', workspace: null }
    return updateHelper(ready, id, parsed)
  })
  ipcMain.handle(IPC.deleteHelper, (_event, id: unknown) => {
    const ready = deps()
    if (typeof id !== 'string' || !ready) return { ok: false, code: 'invalid', message: 'That agent could not be read', workspace: null }
    return deleteHelper(ready, id)
  })
  ipcMain.handle(IPC.listContextFiles, () => {
    const ready = deps()
    if (!ready) return { ok: false, files: [], message: 'Open a folder first' }
    try {
      const files = scanVault(ready.vaultRoot).files
        .filter((file) => file.kind === 'note' || file.kind === 'task')
        .slice(0, 200)
        .map((file) => ({ path: file.path, name: file.path.split('/').pop() ?? file.path }))
      return { ok: true, files, message: null }
    } catch (error) {
      return { ok: false, files: [], message: error instanceof Error ? error.message : 'Files could not be listed' }
    }
  })
  ipcMain.handle(IPC.getActivity, () => activity(deps()))
  ipcMain.handle(IPC.getRun, (_event, runId: unknown) => {
    const ready = deps()
    if (!ready || typeof runId !== 'string') return null
    return getRunDetail(ready, runId)
  })
  ipcMain.handle(IPC.startRun, async (_event, input: unknown) => {
    const ready = deps()
    if (!ready || !isRecord(input) || typeof input.taskId !== 'string' || typeof input.helperId !== 'string' || !Array.isArray(input.contextPaths)) {
      return { ok: false, code: 'invalid', message: 'That run could not be read', runId: null }
    }
    const contextPaths = input.contextPaths.filter((path): path is string => typeof path === 'string')
    await shellPathReady()
    return startStoredRun(ready, { taskId: input.taskId, helperId: input.helperId, contextPaths })
  })
  ipcMain.handle(IPC.answerRun, (_event, input: unknown) => {
    const ready = deps()
    if (!ready || !isRecord(input) || typeof input.runId !== 'string' || typeof input.requestId !== 'number') {
      return { ok: false, code: 'invalid', message: 'That answer could not be read', runId: null }
    }
    const decision = input.decision === 'decline' ? 'decline' : 'accept'
    const answers = isRecord(input.answers) ? Object.fromEntries(Object.entries(input.answers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
    return answerRun(ready, { runId: input.runId, requestId: input.requestId, decision, answers })
  })
  ipcMain.handle(IPC.interruptRun, (_event, runId: unknown) => {
    const ready = deps()
    if (!ready || typeof runId !== 'string') return { ok: false, code: 'invalid', message: 'That run could not be read', runId: null }
    return interruptRun(ready, runId)
  })
  ipcMain.handle(IPC.leaveRun, (_event, runId: unknown) => {
    const ready = deps()
    if (!ready || typeof runId !== 'string') return { ok: false, code: 'invalid', message: 'That run could not be read', runId: null }
    return leaveRun(ready, runId)
  })
  ipcMain.handle(IPC.claudeKeyStatus, () => claudeKeyStatus(settingsDirectory))
  ipcMain.handle(IPC.saveClaudeKey, (_event, key: unknown) => {
    const status = saveClaudeKey(settingsDirectory, key)
    notify()
    return status
  })
  ipcMain.handle(IPC.clearClaudeKey, () => {
    const status = clearClaudeKey(settingsDirectory)
    notify()
    return status
  })
  ipcMain.handle(IPC.grokWebhookStatus, (_event, helperId: unknown) => grokWebhookStatus(settingsDirectory, typeof helperId === 'string' ? helperId : ''))
  ipcMain.handle(IPC.saveGrokWebhook, (_event, helperId: unknown, url: unknown, key: unknown) => {
    const status = saveGrokWebhook(settingsDirectory, helperId, url, key)
    notify()
    return status
  })
  ipcMain.handle(IPC.clearGrokWebhook, (_event, helperId: unknown) => {
    const status = clearGrokWebhook(settingsDirectory, helperId)
    notify()
    return status
  })
  ipcMain.handle(IPC.attachResult, (_event, runId: unknown, text: unknown) => {
    const ready = deps()
    if (!ready || typeof runId !== 'string') return { ok: false, code: 'invalid', message: 'That run could not be read', runId: null }
    return attachResult(ready, runId, text)
  })
  ipcMain.handle(IPC.openBotChat, async (_event, helperId: unknown) => {
    const ready = deps()
    if (!ready || typeof helperId !== 'string') return { ok: false, message: 'That agent could not be read' }
    // Only the chat link saved on a Grok helper opens, and only over https.
    const chatUrl = loadWorkspace({ vaultRoot: ready.vaultRoot, supportDirectory: ready.supportDirectory }).helpers.find((item) => item.id === helperId)?.grok?.chatUrl
    if (!chatUrl || new URL(chatUrl).protocol !== 'https:') return { ok: false, message: 'This agent has no chat link. Add it in the agent settings' }
    await shell.openExternal(chatUrl)
    return { ok: true, message: null }
  })
  ipcMain.handle(IPC.acceptProposal, (_event, proposalId: unknown) => {
    const ready = deps()
    if (!ready || typeof proposalId !== 'string') return { ok: false, code: 'invalid', message: 'That suggestion could not be read' }
    const result = acceptProposal(ready, proposalId)
    notify()
    return result
  })
  ipcMain.handle(IPC.rejectProposal, (_event, proposalId: unknown) => {
    const ready = deps()
    if (!ready || typeof proposalId !== 'string') return { ok: false, code: 'invalid', message: 'That suggestion could not be read' }
    const result = rejectProposal(ready, proposalId)
    notify()
    return result
  })
  return () => {
    // Something in the folder changed: a task title or a helper may be new, so the kept names go too.
    activityNamesKept = null
    const ready = deps()
    if (ready) recoverRuns(ready)
  }
}

/**
 * Helpers and task titles for the activity panel. The window asks for activity several times a second,
 * and walking the folder that often kept the main process busy enough to make the whole app stutter,
 * so the names are kept. They are dropped whenever a run, a helper or anything in the folder changes, so the
 * time limit is only a backstop. The runs themselves are read fresh every time.
 */
const ACTIVITY_NAMES_MS = 30_000
let activityNamesKept: { root: string; at: number; helpers: WorkspaceSnapshot['helpers']; titles: Map<string, string> } | null = null

function activityNames(ready: RunDeps): { helpers: WorkspaceSnapshot['helpers']; titles: Map<string, string> } {
  const now = Date.now()
  if (activityNamesKept && activityNamesKept.root === ready.vaultRoot && now - activityNamesKept.at < ACTIVITY_NAMES_MS && now >= activityNamesKept.at) return activityNamesKept
  const workspace = loadWorkspace({ vaultRoot: ready.vaultRoot, supportDirectory: ready.supportDirectory })
  activityNamesKept = { root: ready.vaultRoot, at: now, helpers: workspace.helpers, titles: new Map(workspace.tasks.map((task) => [task.id, task.title])) }
  return activityNamesKept
}

function activity(ready: RunDeps | null): ActivitySnapshot {
  if (!ready) return { helpers: [], cards: [], pending: null, attention: [], waiting: [], recent: [] }
  const { helpers, titles } = activityNames(ready)
  const { runs, pending } = activityRuns(ready)
  const snapshot = buildActivity({ helpers, runs, taskTitles: titles })
  snapshot.pending = pending
  return snapshot
}

function parseHelper(input: unknown): HelperInput | null {
  if (!isRecord(input) || typeof input.name !== 'string' || typeof input.role !== 'string' || !isConnectionKind(input.connection)) return null
  if (typeof input.instructions !== 'string' || !Array.isArray(input.projectIds)) return null
  if (!(input.workingFolder === null || typeof input.workingFolder === 'string')) return null
  if (!(input.model === null || typeof input.model === 'string')) return null
  if (input.projectIds.some((id) => typeof id !== 'string')) return null
  if (input.parallelLimit !== undefined && typeof input.parallelLimit !== 'number') return null
  if (input.autoPickup !== undefined && typeof input.autoPickup !== 'boolean') return null
  const grok = isRecord(input.grok) && typeof input.grok.botName === 'string'
    ? { botName: input.grok.botName, chatUrl: typeof input.grok.chatUrl === 'string' ? input.grok.chatUrl : null }
    : null
  const zone = isRecord(input.zone) && Array.isArray(input.zone.folders) && isZoneMode(input.zone.mode)
    ? { folders: input.zone.folders.filter((folder): folder is string => typeof folder === 'string'), mode: input.zone.mode, meetings: input.zone.meetings === true }
    : undefined
  return {
    name: input.name,
    role: input.role,
    connection: input.connection,
    projectIds: input.projectIds as string[],
    workingFolder: input.workingFolder,
    instructions: input.instructions,
    model: input.model,
    parallelLimit: input.parallelLimit ?? 1,
    autoPickup: input.autoPickup ?? false,
    grok,
    zone,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
