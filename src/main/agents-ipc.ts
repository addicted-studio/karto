import { addItem, readPockets, writePockets } from '../domain/pocket'
import { RULES_FILE } from '../shared/agent-rules'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { ipcMain } from 'electron'
import { ensureVault, readVaultId } from '../domain/flow-store'
import { readFileRevision } from '../domain/revision'
import { resolveVaultRelative } from '../domain/vault-tree'
import { loadWorkspace } from '../domain/workspace'
import { writeAtomic } from '../domain/write-service'
import { connectClient, copyableConfig, detectClients, disconnectClient, type ClientEnvironment } from '../mcp/clients'
import { createConnection, listConnections, removeConnection, updateConnection } from '../mcp/connections'
import { endpointFile } from '../mcp/server'
import { agentRunKey, journalPath, journalStart } from '../mcp/tools'
import { openRunStore, runsDatabasePath } from '../runs/database'
import type { AgentActionRow, AgentClientKind } from '../shared/agents'
import { CLIENT_LABEL, isAgentClientKind } from '../shared/agents'
import { IPC, type AgentsMdPlanView, type AgentsSnapshot } from '../shared/ipc'
import { createRules, readRules } from '../domain/agent-rules'
import { planAgentsMd, type AgentsMdPlan } from '../domain/agents-md'
import { isHookClient, previewHook, setHook } from '../mcp/hooks'
import type { ProposalRecord } from '../shared/runs'
import { onlineOffered } from '../storage/online'
import { readLocalSettings } from '../storage/settings'
import { shellPathReady } from './shell-path'

export function registerAgentsIpc(settingsDirectory: string, notify: () => void): void {
  const openFolder = (): string | null => {
    const read = readLocalSettings(settingsDirectory)
    return read.readable ? read.settings.vaultPath : null
  }
  /** The open vault with its id. A folder gets its id (and .karto) the first time something needs it. */
  const vault = (create = false): { vaultRoot: string; vaultId: string } | null => {
    const vaultRoot = openFolder()
    if (!vaultRoot) return null
    const existing = readVaultId(vaultRoot)
    if (existing) return { vaultRoot, vaultId: existing }
    if (!create) return null
    const ensured = ensureVault(vaultRoot, settingsDirectory)
    return ensured.ok ? { vaultRoot, vaultId: ensured.vaultId } : null
  }
  const environment = (): ClientEnvironment => ({
    home: homedir(),
    env: process.env,
    supportDirectory: settingsDirectory,
    endpointFile: endpointFile(settingsDirectory),
  })

  const snapshot = async (): Promise<AgentsSnapshot> => {
    await shellPathReady()
    const folder = openFolder()
    const open = vault()
    const connections = listConnections(settingsDirectory).filter((item) => open !== null && item.vaultId === open.vaultId)
    const workspace = folder ? loadWorkspace({ vaultRoot: folder, supportDirectory: settingsDirectory }) : null
    const helpers = workspace?.helpers ?? []
    const projects = (workspace?.projects ?? []).filter((project) => !project.archived).map((project) => {
      const path = journalPath(project)
      let exists = false
      try {
        exists = folder ? readFileRevision(resolveVaultRelative(folder, path)) !== null : false
      } catch {
        exists = false
      }
      return { id: project.id, name: project.name, journalPath: path, journalExists: exists }
    })
    return { ready: Boolean(folder), online: onlineOffered(settingsDirectory), rules: folder ? readRules(folder) : null, cards: detectClients(environment(), connections), helpers: helpers.map((helper) => ({ id: helper.id, name: helper.name, mode: helper.zone.mode, folders: helper.zone.folders })), projects, actions: actions(open?.vaultId ?? null, helpers) }
  }

  const actions = (vaultId: string | null, helpers: Array<{ id: string; name: string }>): AgentActionRow[] => {
    if (!vaultId) return []
    const store = openRunStore(runsDatabasePath(settingsDirectory, vaultId))
    try {
      const connections = listConnections(settingsDirectory)
      return store.listAgentActions(50).map((action) => ({
        at: action.at,
        helperName: helpers.find((helper) => helper.id === action.helperId)?.name ?? 'A removed agent',
        client: CLIENT_LABEL[connections.find((item) => item.id === action.connectionId)?.client ?? 'other'],
        tool: action.tool,
        target: action.target,
        outcome: action.outcome,
        detail: action.detail,
      }))
    } finally {
      store.close()
    }
  }

  ipcMain.handle(IPC.agentsSnapshot, () => snapshot())

  ipcMain.handle(IPC.connectAgentClient, async (_event, kind: unknown, helperId: unknown) => {
    const open = vault(true)
    if (!open) return { ok: false, message: 'Open a folder first' }
    if (!isAgentClientKind(kind) || typeof helperId !== 'string') return { ok: false, message: 'That could not be read' }
    const helper = loadWorkspace({ vaultRoot: open.vaultRoot, supportDirectory: settingsDirectory }).helpers.find((item) => item.id === helperId)
    if (!helper) return { ok: false, message: 'Choose an agent first. Its access decides what the agent may touch' }
    await shellPathReady()
    const previous = listConnections(settingsDirectory).filter((item) => item.client === kind)
    const connection = createConnection(settingsDirectory, { client: kind, helperId, vaultId: open.vaultId })
    const result = await connectClient(environment(), kind, connection)
    if (!result.ok) {
      removeConnection(settingsDirectory, connection.id)
    } else {
      // The client now carries only the new id; older records for it would never be used again.
      for (const old of previous) removeConnection(settingsDirectory, old.id)
    }
    notify()
    return result
  })

  ipcMain.handle(IPC.disconnectAgentClient, async (_event, kind: unknown) => {
    if (!isAgentClientKind(kind)) return { ok: false, message: 'That could not be read' }
    await shellPathReady()
    const result = await disconnectClient(environment(), kind)
    if (result.ok) {
      for (const old of listConnections(settingsDirectory).filter((item) => item.client === kind)) removeConnection(settingsDirectory, old.id)
    }
    notify()
    return result
  })

  ipcMain.handle(IPC.setConnectionHelper, (_event, kind: unknown, helperId: unknown) => {
    if (!isAgentClientKind(kind) || typeof helperId !== 'string') return { ok: false, message: 'That could not be read' }
    const connection = listConnections(settingsDirectory).find((item) => item.client === kind)
    if (!connection) return { ok: false, message: 'Connect the app first' }
    updateConnection(settingsDirectory, connection.id, { helperId })
    notify()
    return { ok: true, message: null }
  })

  ipcMain.handle(IPC.agentConfig, (_event, helperId: unknown, kind: unknown) => {
    const open = vault(true)
    if (!open || typeof helperId !== 'string') return null
    const client = kind === 'grok-bot' ? 'grok-bot' : 'other'
    const existing = listConnections(settingsDirectory).find((item) => item.client === client && item.helperId === helperId && item.vaultId === open.vaultId)
    const connection = existing ?? createConnection(settingsDirectory, { client, helperId, vaultId: open.vaultId })
    notify()
    return copyableConfig(connection, endpointFile(settingsDirectory))
  })

  ipcMain.handle(IPC.agentProposals, () => {
    const open = vault()
    if (!open) return []
    const store = openRunStore(runsDatabasePath(settingsDirectory, open.vaultId))
    try {
      return store.listProposals().filter((proposal: ProposalRecord) => proposal.runId.startsWith(agentRunKey('')) && proposal.status === 'pending')
    } finally {
      store.close()
    }
  })

  /** The connection a client's card is bound to right now: the one its config names. */
  const boundConnection = (kind: AgentClientKind) => {
    const open = vault()
    if (!open) return null
    const card = detectClients(environment(), listConnections(settingsDirectory).filter((item) => item.vaultId === open.vaultId)).find((item) => item.kind === kind)
    return card?.connection ?? null
  }

  ipcMain.handle(IPC.hookPreview, (_event, kind: unknown, on: unknown) => {
    if (!isAgentClientKind(kind) || !isHookClient(kind)) return { message: 'This app has no session-end hooks' }
    const connection = boundConnection(kind)
    if (!connection) return { message: `Connect ${CLIENT_LABEL[kind]} first` }
    return previewHook(environment(), kind, connection, on === true)
  })

  ipcMain.handle(IPC.setHook, (_event, kind: unknown, on: unknown) => {
    if (!isAgentClientKind(kind) || !isHookClient(kind)) return { ok: false, message: 'This app has no session-end hooks' }
    const connection = boundConnection(kind)
    if (!connection) return { ok: false, message: `Connect ${CLIENT_LABEL[kind]} first` }
    const result = setHook(environment(), kind, connection, on === true)
    notify()
    return result
  })

  ipcMain.handle(IPC.createAgentRules, (_event, text: unknown) => {
    const folder = openFolder()
    if (!folder) return { ok: false, message: 'Open a folder first' }
    if (typeof text !== 'string' || text.length > 100_000) return { ok: false, message: 'That could not be read' }
    const result = createRules(folder, text)
    if (result.ok) {
      // At hand right away: from the pocket the rules can be dragged into any AI app. Without it they still work.
      const pockets = readPockets(folder)
      writePockets(folder, settingsDirectory, addItem(pockets, pockets.pockets[0]!.id, RULES_FILE).file)
      notify()
    }
    return result
  })

  /** The AGENTS.md block for a helper: what Karto would write, from the files as they are right now. */
  const agentsMdPlanFor = (helperId: string): { vaultRoot: string; plan: AgentsMdPlan } | { message: string } => {
    const open = vault(true)
    if (!open) return { message: 'Open a folder first' }
    const workspace = loadWorkspace({ vaultRoot: open.vaultRoot, supportDirectory: settingsDirectory })
    const helper = workspace.helpers.find((item) => item.id === helperId)
    if (!helper) return { message: 'That agent is not in this folder' }
    const journals: Record<string, string> = {}
    for (const project of workspace.projects) {
      // Every project has a journal: the file appears with the first entry.
      journals[project.id] = journalPath(project)
    }
    return { vaultRoot: open.vaultRoot, plan: planAgentsMd(open.vaultRoot, { helper, projects: workspace.projects, journals }) }
  }

  ipcMain.handle(IPC.agentsMdPlan, (_event, helperId: unknown): AgentsMdPlanView | null => {
    if (typeof helperId !== 'string') return null
    const planned = agentsMdPlanFor(helperId)
    if ('message' in planned) return null
    return { changes: planned.plan.changes.map((change) => ({ path: change.path, isNew: change.before === null, diff: change.diff, reason: change.reason })), notes: planned.plan.notes }
  })

  ipcMain.handle(IPC.agentsMdApply, (_event, helperId: unknown) => {
    if (typeof helperId !== 'string') return { ok: false, message: 'That could not be read' }
    const planned = agentsMdPlanFor(helperId)
    if ('message' in planned) return { ok: false, message: planned.message }
    const ensured = ensureVault(planned.vaultRoot, settingsDirectory)
    if (!ensured.ok) return { ok: false, message: ensured.message }
    const written: string[] = []
    for (const change of planned.plan.changes) {
      const absolute = resolveVaultRelative(planned.vaultRoot, change.path)
      try {
        mkdirSync(dirname(absolute), { recursive: true })
        writeAtomic({ path: absolute, contents: Buffer.from(change.after, 'utf8'), baseRevision: readFileRevision(absolute)?.revision ?? null, backupsRoot: ensured.backups })
        written.push(change.path)
      } catch (error) {
        notify()
        return { ok: false, message: `${change.path}: ${error instanceof Error ? error.message : 'could not be written'}${written.length > 0 ? ` Written before that: ${written.join(', ')}` : ''}` }
      }
    }
    notify()
    return { ok: true, message: written.length > 0 ? `Written: ${written.join(', ')}` : 'Everything was already up to date' }
  })

  ipcMain.handle(IPC.createProjectJournal, (_event, projectId: unknown) => {
    const open = vault(true)
    if (!open || typeof projectId !== 'string') return { ok: false, message: 'Open a folder first' }
    const project = loadWorkspace({ vaultRoot: open.vaultRoot, supportDirectory: settingsDirectory }).projects.find((item) => item.id === projectId)
    if (!project) return { ok: false, message: 'That project is not in this folder' }
    const ensured = ensureVault(open.vaultRoot, settingsDirectory)
    if (!ensured.ok) return { ok: false, message: ensured.message }
    const relative = journalPath(project)
    const absolute = resolveVaultRelative(open.vaultRoot, relative)
    if (readFileRevision(absolute)) return { ok: true, message: `${relative} already exists` }
    mkdirSync(dirname(absolute), { recursive: true })
    writeAtomic({ path: absolute, contents: Buffer.from(journalStart(project), 'utf8'), baseRevision: null, backupsRoot: ensured.backups })
    notify()
    return { ok: true, message: `Created ${relative}` }
  })
}

export type { AgentClientKind }
