import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import type { ConnectionKind, ObservedCapabilities } from '../shared/helpers'
import type {
  PendingRequest,
  PlanStep,
  ProposalRecord,
  PublicEvent,
  RunRecord,
  RunStatus,
  SubagentRecord,
} from '../shared/runs'
import { isRunStatus, publicEventLabel } from '../shared/runs'
import type { RevisionStamp } from '../shared/tasks'

export function runsDatabasePath(supportDirectory: string, vaultId: string): string {
  return join(supportDirectory, 'vaults', vaultId, 'runs.sqlite')
}

export interface RunStore {
  close: () => void
  listRuns: () => RunRecord[]
  getRun: (id: string) => RunRecord | null
  insertRun: (run: RunRecord) => void
  updateRun: (id: string, patch: Partial<RunRecord>) => void
  appendEvent: (runId: string, eventId: string, at: string, type: string, payload: unknown) => boolean
  listEvents: (runId: string) => PublicEvent[]
  listProposals: (runId?: string) => ProposalRecord[]
  insertProposal: (proposal: ProposalRecord) => void
  updateProposal: (id: string, patch: Partial<ProposalRecord>) => void
  upsertSubagent: (subagent: SubagentRecord) => void
  listSubagents: (runId: string) => SubagentRecord[]
  setPending: (runId: string, pending: PendingRequest | null) => void
  getPending: (runId: string) => PendingRequest | null
  openRuns: () => RunRecord[]
  appendAgentAction: (action: Omit<AgentAction, 'id'>) => void
  listAgentActions: (limit?: number) => AgentAction[]
}

/** One call an outside agent made through Karto's MCP server: what it touched and what came of it. */
export interface AgentAction {
  id: number
  connectionId: string
  helperId: string | null
  at: string
  tool: string
  target: string | null
  outcome: 'ok' | 'refused' | 'error'
  detail: string | null
}

export function openRunStore(filePath: string): RunStore {
  mkdirSync(dirname(filePath), { recursive: true })
  const db = new Database(filePath)
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      vault_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      helper_id TEXT NOT NULL,
      adapter TEXT NOT NULL,
      status TEXT NOT NULL,
      thread_id TEXT,
      turn_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT,
      instructions TEXT NOT NULL,
      context_json TEXT NOT NULL,
      prompt TEXT NOT NULL,
      summary TEXT NOT NULL,
      error_code TEXT,
      error_message TEXT,
      task_revision_json TEXT NOT NULL,
      task_title TEXT NOT NULL,
      task_body TEXT NOT NULL,
      diverged INTEGER NOT NULL,
      plan_json TEXT NOT NULL,
      scratch_path TEXT,
      pending_json TEXT
    );
    CREATE TABLE IF NOT EXISTS events (
      run_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      at TEXT NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (run_id, event_id)
    );
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      path TEXT NOT NULL,
      kind TEXT NOT NULL,
      base_hash TEXT NOT NULL,
      base_revision_json TEXT,
      before_text TEXT NOT NULL,
      after_text TEXT NOT NULL,
      diff TEXT NOT NULL,
      reason TEXT NOT NULL,
      applicable INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      conflict_message TEXT
    );
    CREATE TABLE IF NOT EXISTS subagents (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      parent_id TEXT,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      status TEXT NOT NULL,
      last_action TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      result TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      connection_id TEXT NOT NULL,
      helper_id TEXT,
      at TEXT NOT NULL,
      tool TEXT NOT NULL,
      target TEXT,
      outcome TEXT NOT NULL,
      detail TEXT
    );
  `)
  return {
    close: () => db.close(),
    // Times are kept to the second, so insertion order breaks ties: the run started last is listed first.
    listRuns: () => db.prepare('SELECT * FROM runs ORDER BY created_at DESC, rowid DESC').all().map(runFromRow),
    getRun: (id) => {
      const row = db.prepare('SELECT * FROM runs WHERE id = ?').get(id)
      return row ? runFromRow(row) : null
    },
    insertRun: (run) => {
      db.prepare(
        `INSERT INTO runs (
          id, vault_id, task_id, helper_id, adapter, status, thread_id, turn_id,
          created_at, updated_at, started_at, finished_at, instructions, context_json,
          prompt, summary, error_code, error_message, task_revision_json, task_title,
          task_body, diverged, plan_json, scratch_path, pending_json
        ) VALUES (
          @id, @vaultId, @taskId, @helperId, @adapter, @status, @threadId, @turnId,
          @createdAt, @updatedAt, @startedAt, @finishedAt, @instructions, @context,
          @prompt, @summary, @errorCode, @errorMessage, @taskRevision, @taskTitle,
          @taskBody, @diverged, @plan, @scratchPath, NULL
        )`,
      ).run({
        ...run,
        context: JSON.stringify(run.contextPaths),
        taskRevision: JSON.stringify(run.taskRevision),
        diverged: run.diverged ? 1 : 0,
        plan: JSON.stringify(run.plan),
      })
    },
    updateRun: (id, patch) => {
      const current = db.prepare('SELECT * FROM runs WHERE id = ?').get(id)
      if (!current) return
      const next = { ...runFromRow(current), ...patch, id }
      db.prepare(
        `UPDATE runs SET
          status = @status, thread_id = @threadId, turn_id = @turnId, updated_at = @updatedAt,
          started_at = @startedAt, finished_at = @finishedAt, summary = @summary,
          error_code = @errorCode, error_message = @errorMessage, diverged = @diverged,
          plan_json = @plan, scratch_path = @scratchPath
        WHERE id = @id`,
      ).run({
        ...next,
        diverged: next.diverged ? 1 : 0,
        plan: JSON.stringify(next.plan),
      })
    },
    appendEvent: (runId, eventId, at, type, payload) => {
      const result = db.prepare(
        'INSERT OR IGNORE INTO events (run_id, event_id, at, type, payload_json) VALUES (?, ?, ?, ?, ?)',
      ).run(runId, eventId, at, type, JSON.stringify(payload ?? null))
      return result.changes > 0
    },
    listEvents: (runId) => {
      const rows = db.prepare('SELECT * FROM events WHERE run_id = ? ORDER BY at, rowid').all(runId) as Array<{
        event_id: string
        at: string
        type: string
        payload_json: string
      }>
      const events: PublicEvent[] = []
      for (const row of rows) {
        let payload: unknown = null
        try {
          payload = JSON.parse(row.payload_json) as unknown
        } catch {
          payload = null
        }
        const label = publicEventLabel(row.type, payload)
        if (!label) continue
        events.push({ eventId: row.event_id, at: row.at, type: row.type, label })
      }
      return events
    },
    listProposals: (runId) => {
      const rows = runId
        ? db.prepare('SELECT * FROM proposals WHERE run_id = ? ORDER BY created_at').all(runId)
        : db.prepare('SELECT * FROM proposals ORDER BY created_at DESC').all()
      return rows.map(proposalFromRow)
    },
    insertProposal: (proposal) => {
      db.prepare(
        `INSERT INTO proposals (
          id, run_id, path, kind, base_hash, base_revision_json, before_text, after_text,
          diff, reason, applicable, status, created_at, decided_at, conflict_message
        ) VALUES (
          @id, @runId, @path, @kind, @baseHash, @baseRevision, @beforeText, @afterText,
          @diff, @reason, @applicable, @status, @createdAt, @decidedAt, @conflictMessage
        )`,
      ).run({
        ...proposal,
        baseRevision: proposal.baseRevision ? JSON.stringify(proposal.baseRevision) : null,
        applicable: proposal.applicable ? 1 : 0,
      })
    },
    updateProposal: (id, patch) => {
      const current = db.prepare('SELECT * FROM proposals WHERE id = ?').get(id)
      if (!current) return
      const next = { ...proposalFromRow(current), ...patch, id }
      db.prepare(
        `UPDATE proposals SET status = @status, decided_at = @decidedAt, conflict_message = @conflictMessage,
          applicable = @applicable, after_text = @afterText WHERE id = @id`,
      ).run({ ...next, applicable: next.applicable ? 1 : 0 })
    },
    upsertSubagent: (subagent) => {
      db.prepare(
        `INSERT INTO subagents (id, run_id, parent_id, name, role, status, last_action, updated_at, result)
         VALUES (@id, @runId, @parentId, @name, @role, @status, @lastAction, @updatedAt, @result)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status, last_action = excluded.last_action,
           updated_at = excluded.updated_at, result = excluded.result, name = excluded.name, role = excluded.role`,
      ).run(subagent)
    },
    listSubagents: (runId) => db.prepare('SELECT * FROM subagents WHERE run_id = ? ORDER BY updated_at').all(runId).map(subagentFromRow),
    setPending: (runId, pending) => {
      db.prepare('UPDATE runs SET pending_json = ? WHERE id = ?').run(pending ? JSON.stringify(pending) : null, runId)
    },
    getPending: (runId) => {
      const row = db.prepare('SELECT pending_json FROM runs WHERE id = ?').get(runId) as { pending_json: string | null } | undefined
      if (!row?.pending_json) return null
      try {
        return JSON.parse(row.pending_json) as PendingRequest
      } catch {
        return null
      }
    },
    openRuns: () => db.prepare(
      `SELECT * FROM runs WHERE status IN ('queued', 'starting', 'running', 'awaiting_input', 'delivered', 'unknown') ORDER BY created_at, rowid`,
    ).all().map(runFromRow),
    appendAgentAction: (action) => {
      db.prepare(
        'INSERT INTO agent_actions (connection_id, helper_id, at, tool, target, outcome, detail) VALUES (@connectionId, @helperId, @at, @tool, @target, @outcome, @detail)',
      ).run(action)
    },
    listAgentActions: (limit = 200) => (db.prepare('SELECT * FROM agent_actions ORDER BY id DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>).map((row) => ({
      id: Number(row.id),
      connectionId: String(row.connection_id),
      helperId: typeof row.helper_id === 'string' ? row.helper_id : null,
      at: String(row.at),
      tool: String(row.tool),
      target: typeof row.target === 'string' ? row.target : null,
      outcome: row.outcome === 'refused' || row.outcome === 'error' ? row.outcome : 'ok',
      detail: typeof row.detail === 'string' ? row.detail : null,
    })),
  }
}

function runFromRow(row: unknown): RunRecord {
  const record = row as Record<string, unknown>
  const status = isRunStatus(record.status) ? record.status : 'unknown'
  return {
    id: String(record.id),
    vaultId: String(record.vault_id),
    taskId: String(record.task_id),
    helperId: String(record.helper_id),
    adapter: (record.adapter === 'claude' || record.adapter === 'grok' ? record.adapter : 'codex') as ConnectionKind,
    status: status as RunStatus,
    threadId: textOrNull(record.thread_id),
    turnId: textOrNull(record.turn_id),
    createdAt: String(record.created_at),
    updatedAt: String(record.updated_at),
    startedAt: textOrNull(record.started_at),
    finishedAt: textOrNull(record.finished_at),
    instructions: String(record.instructions ?? ''),
    contextPaths: parseStringArray(record.context_json),
    prompt: String(record.prompt ?? ''),
    summary: String(record.summary ?? ''),
    errorCode: textOrNull(record.error_code),
    errorMessage: textOrNull(record.error_message),
    taskRevision: parseRevision(record.task_revision_json),
    taskTitle: String(record.task_title ?? ''),
    taskBody: String(record.task_body ?? ''),
    diverged: record.diverged === 1,
    plan: parsePlan(record.plan_json),
    scratchPath: textOrNull(record.scratch_path),
  }
}

function proposalFromRow(row: unknown): ProposalRecord {
  const record = row as Record<string, unknown>
  const kind = record.kind === 'add' || record.kind === 'delete' ? record.kind : 'update'
  const status = record.status === 'accepted' || record.status === 'rejected' ? record.status : 'pending'
  return {
    id: String(record.id),
    runId: String(record.run_id),
    path: String(record.path),
    kind,
    baseHash: String(record.base_hash ?? ''),
    baseRevision: record.base_revision_json ? parseRevision(record.base_revision_json) : null,
    beforeText: String(record.before_text ?? ''),
    afterText: String(record.after_text ?? ''),
    diff: String(record.diff ?? ''),
    reason: String(record.reason ?? ''),
    applicable: record.applicable === 1,
    status,
    createdAt: String(record.created_at),
    decidedAt: textOrNull(record.decided_at),
    conflictMessage: textOrNull(record.conflict_message),
  }
}

function subagentFromRow(row: unknown): SubagentRecord {
  const record = row as Record<string, unknown>
  return {
    id: String(record.id),
    runId: String(record.run_id),
    parentId: textOrNull(record.parent_id),
    name: String(record.name ?? 'Nested agent'),
    role: String(record.role ?? ''),
    status: String(record.status ?? 'unknown'),
    lastAction: String(record.last_action ?? ''),
    updatedAt: String(record.updated_at),
    result: textOrNull(record.result),
  }
}

function parseRevision(value: unknown): RevisionStamp {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) as RevisionStamp : value as RevisionStamp
    if (parsed && typeof parsed.mtimeNs === 'string' && typeof parsed.size === 'number' && typeof parsed.sha256 === 'string') {
      return parsed
    }
  } catch {
    // fall through
  }
  return { mtimeNs: '0', size: 0, sha256: '' }
}

function parsePlan(value: unknown): PlanStep[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) as PlanStep[] : []
    if (!Array.isArray(parsed)) return []
    return parsed.filter((step) => step && typeof step.step === 'string' && (step.status === 'pending' || step.status === 'inProgress' || step.status === 'completed'))
  } catch {
    return []
  }
}

function parseStringArray(value: unknown): string[] {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) as unknown : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export type { ObservedCapabilities }
