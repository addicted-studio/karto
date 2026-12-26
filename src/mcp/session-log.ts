import { ensureVault } from '../domain/flow-store'
import { readFileRevision } from '../domain/revision'
import { resolveVaultRelative } from '../domain/vault-tree'
import { appendTaskTrail, loadWorkspace } from '../domain/workspace'
import { resumeCommand, shortenHome, trailStamp } from '../domain/trail'
import { homedir } from 'node:os'
import { writeAtomic } from '../domain/write-service'
import { openRunStore, runsDatabasePath, type AgentAction } from '../runs/database'
import { CLIENT_LABEL } from '../shared/agents'
import { nowIso } from '../shared/tasks'
import { updateConnection } from './connections'
import { journalPath, type ToolContext } from './tools'

/**
 * What the session-end hook delivers. The fields are the clients' own (session_id, cwd, reason); Karto
 * reads the two it names in the journal and ignores the rest. The transcript path is not opened.
 */
export interface SessionEndEvent {
  sessionId: string | null
  cwd: string | null
  reason: string | null
  event: string | null
}

export function parseSessionEnd(value: unknown): SessionEndEvent | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const text = (input: unknown): string | null => (typeof input === 'string' && input.length > 0 ? input.slice(0, 500) : null)
  return { sessionId: text(record.session_id), cwd: text(record.cwd), reason: text(record.reason), event: text(record.hook_event_name) }
}

/**
 * One dated entry per journal of the helper's projects: the session, and what it did through Karto since
 * the previous session end. Journals the user has not created are left alone. Karto writes this itself,
 * so it needs no mode: it is a record of the connection, not the agent's words.
 */
export function logSessionEnd(context: ToolContext, event: SessionEndEvent): { logged: string[] } {
  const now = (context.now ?? (() => new Date()))()
  const stamp = nowIso(now)
  const since = context.connection.lastHookAt
  const actions = actionsSince(context, since)
  const projects = loadWorkspace({ vaultRoot: context.vaultRoot, supportDirectory: context.supportDirectory }).projects.filter((project) => !project.archived && context.helper.projectIds.includes(project.id))
  const logged: string[] = []
  const lines = [`## ${stamp} · ${context.helper.name} via ${CLIENT_LABEL[context.connection.client]} · session ended`, '']
  lines.push(`- Session${event.sessionId ? ` ${event.sessionId}` : ''}${event.cwd ? ` in ${event.cwd}` : ''}${event.reason && event.reason !== 'other' ? ` (${event.reason})` : ''}`)
  lines.push(`- Through Karto${since ? ` since ${since}` : ''}: ${summarize(actions)}`)
  const entry = `\n${lines.join('\n')}\n`
  for (const project of projects) {
    const relative = journalPath(project)
    const absolute = resolveVaultRelative(context.vaultRoot, relative)
    const current = readFileRevision(absolute)
    if (!current) continue
    const vault = ensureVault(context.vaultRoot, context.supportDirectory)
    if (!vault.ok) break
    try {
      writeAtomic({ path: absolute, contents: Buffer.concat([current.bytes, Buffer.from(entry, 'utf8')]), baseRevision: current.revision, backupsRoot: vault.backups })
      logged.push(relative)
    } catch {
      // A journal changed under us or could not be written; the other journals still get their line.
    }
  }
  // The tasks this session touched get a trail line of their own, with the command that reopens the session.
  const touched = [...new Set(actions.filter((action) => action.outcome === 'ok' && action.target?.startsWith('task ')).map((action) => action.target!.slice(5)))]
  for (const taskId of touched) {
    const taskCalls = actions.filter((action) => action.target === `task ${taskId}`).length
    const resume = event.sessionId ? resumeCommand(context.connection.client, event.sessionId) : null
    const text = [
      `session ${event.sessionId ?? 'unknown'}${event.cwd ? ` in ${shortenHome(event.cwd, homedir())}` : ''}`,
      `${taskCalls} ${taskCalls === 1 ? 'call' : 'calls'} on this task`,
      ...(resume ? [`resume: \`${resume}\``] : []),
    ].join(' · ')
    appendTaskTrail({ vaultRoot: context.vaultRoot, supportDirectory: context.supportDirectory, now }, taskId, {
      stamp: trailStamp(now),
      source: `${CLIENT_LABEL[context.connection.client]} (${context.helper.name})`,
      text,
    })
  }
  updateConnection(context.supportDirectory, context.connection.id, { lastHookAt: stamp })
  return { logged }
}

function actionsSince(context: ToolContext, since: string | null): AgentAction[] {
  try {
    const store = openRunStore(runsDatabasePath(context.supportDirectory, context.vaultId))
    try {
      return store.listAgentActions(1000).filter((action) => action.connectionId === context.connection.id && (since === null || action.at > since))
    } finally {
      store.close()
    }
  } catch {
    return []
  }
}

function summarize(actions: readonly AgentAction[]): string {
  if (actions.length === 0) return 'no calls'
  const byTool = new Map<string, number>()
  for (const action of actions) byTool.set(action.tool, (byTool.get(action.tool) ?? 0) + 1)
  const tools = [...byTool.entries()].sort((left, right) => right[1] - left[1]).map(([tool, count]) => (count > 1 ? `${tool} ×${count}` : tool)).join(', ')
  const refused = actions.filter((action) => action.outcome !== 'ok').length
  const targets = [...new Set(actions.filter((action) => action.outcome === 'ok' && action.target).map((action) => action.target!))].slice(0, 8)
  return `${actions.length} ${actions.length === 1 ? 'call' : 'calls'} (${tools})${refused > 0 ? `, ${refused} refused` : ''}${targets.length > 0 ? `; touched ${targets.join(', ')}` : ''}`
}
