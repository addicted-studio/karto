import { recordAuthor } from '../domain/authors'
import { loadWorkspace } from '../domain/workspace'
import { findConnection } from '../mcp/connections'
import { CLIENT_LABEL } from '../shared/agents'
import { connectionLabel } from '../shared/helpers'
import { mkdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { ensureVault, readAllConflicts, readVaultId, removeConflict } from '../domain/flow-store'
import { saveNote, sourceOwning } from '../domain/note-save'
import { writesAtOnce } from '../domain/agent-writes'
import { steersAgents } from '../domain/project-files'
import { readFileRevision } from '../domain/revision'
import { resolveVaultRelative } from '../domain/vault-tree'
import { noteBackupRoot } from '../domain/versions'
import { writeAtomic } from '../domain/write-service'
import { openRunStore, runsDatabasePath } from '../runs/database'
import type { ProposalRecord } from '../shared/runs'
import { nowIso } from '../shared/tasks'
import type { RunDeps } from './run-types'

export function acceptProposal(deps: RunDeps, proposalId: string): { ok: boolean; code: string; message: string | null } {
  return decide(deps, proposalId, 'accepted')
}

export function rejectProposal(deps: RunDeps, proposalId: string): { ok: boolean; code: string; message: string | null } {
  return decide(deps, proposalId, 'rejected')
}

function decide(deps: RunDeps, proposalId: string, decision: 'accepted' | 'rejected'): { ok: boolean; code: string; message: string | null } {
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { ok: false, code: 'flow_setup', message: 'This folder is not set up for agents' }
  const store = openRunStore(runsDatabasePath(deps.supportDirectory, vaultId))
  try {
    const proposal = store.listProposals().find((item) => item.id === proposalId)
    if (!proposal || proposal.status !== 'pending') return { ok: false, code: 'missing_proposal', message: 'That suggestion is no longer open' }
    if (decision === 'rejected') {
      store.updateProposal(proposalId, { status: 'rejected', decidedAt: nowIso(new Date()) })
      return { ok: true, code: 'ok', message: null }
    }
    if (!proposal.applicable) return { ok: false, code: 'not_applicable', message: 'Karto could not match this diff to the file. Nothing was written' }
    const written = applyProposal(deps, proposal)
    if (!written.ok) {
      store.updateProposal(proposalId, { conflictMessage: written.message })
      return written
    }
    if (proposal.kind !== 'delete') recordAuthor(deps.supportDirectory, deps.vaultRoot, proposal.path, Buffer.from(proposal.afterText, 'utf8'), agentOf(deps, store, proposal))
    store.updateProposal(proposalId, { status: 'accepted', decidedAt: nowIso(new Date()), conflictMessage: null })
    return { ok: true, code: 'ok', message: null }
  } finally {
    store.close()
  }
}

/** The agent behind a change: the helper and the app it came through. */
function agentOf(deps: RunDeps, store: ReturnType<typeof openRunStore>, proposal: ProposalRecord): string {
  const helpers = loadWorkspace({ vaultRoot: deps.vaultRoot, supportDirectory: deps.supportDirectory }).helpers
  if (proposal.runId.startsWith('mcp:')) {
    const connection = findConnection(deps.supportDirectory, proposal.runId.slice(4))
    const helper = helpers.find((item) => item.id === connection?.helperId)
    if (connection) return `${helper?.name ?? 'Agent'} · ${CLIENT_LABEL[connection.client]}`
  } else {
    const run = store.getRun(proposal.runId)
    const helper = helpers.find((item) => item.id === run?.helperId)
    if (helper) return `${helper.name} · ${connectionLabel(helper.connection)}`
  }
  return /^(.{1,80}?) via (.{1,40}?):/.exec(proposal.reason)?.slice(1, 3).join(' · ') ?? 'Agent'
}

function applyProposal(deps: RunDeps, proposal: ProposalRecord): { ok: boolean; code: string; message: string | null } {
  let absolute: string
  try {
    absolute = resolveVaultRelative(deps.vaultRoot, proposal.path)
  } catch (error) {
    return { ok: false, code: 'invalid', message: error instanceof Error ? error.message : 'That path stays outside the folder' }
  }
  if (proposal.kind === 'delete') {
    const current = readFileRevision(absolute)
    if (!current || !proposal.baseRevision || current.revision.sha256 !== proposal.baseRevision.sha256) {
      return { ok: false, code: 'conflict', message: 'The file changed, so Karto did not remove it' }
    }
    const backup = noteBackupRoot(deps.supportDirectory, deps.vaultRoot)
    mkdirSync(backup, { recursive: true })
    writeAtomic({ path: join(backup, `${proposal.id}.deleted`), contents: current.bytes, baseRevision: null, backupsRoot: backup })
    unlinkSync(absolute)
    return { ok: true, code: 'ok', message: null }
  }
  if (proposal.path.toLowerCase().endsWith('.md') && proposal.baseRevision) {
    // Only the text decides: a file touched without a change (moved, synced, renamed folder) still takes it.
    const now = readFileRevision(absolute)
    const expected = now && now.revision.sha256 === proposal.baseRevision.sha256 ? now.revision : proposal.baseRevision
    const saved = saveNote({
      vaultRoot: deps.vaultRoot,
      supportDirectory: deps.supportDirectory,
      relativePath: proposal.path,
      text: proposal.afterText,
      expected,
      keepConflict: false,
    })
    if (!saved.ok) return { ok: false, code: saved.code, message: saved.message }
    return { ok: true, code: 'ok', message: null }
  }
  const current = readFileRevision(absolute)
  if (proposal.baseRevision) {
    if (!current || current.revision.sha256 !== proposal.baseRevision.sha256) {
      return { ok: false, code: 'conflict', message: 'The file changed, so Karto did not overwrite it' }
    }
  } else if (current) {
    return { ok: false, code: 'conflict', message: 'A file is already at that path, so Karto did not replace it' }
  }
  const vault = ensureVault(deps.vaultRoot, deps.supportDirectory)
  if (!vault.ok) return { ok: false, code: 'flow_setup', message: vault.message }
  mkdirSync(join(absolute, '..'), { recursive: true })
  writeAtomic({
    path: absolute,
    contents: Buffer.from(proposal.afterText, 'utf8'),
    baseRevision: current?.revision ?? null,
    backupsRoot: noteBackupRoot(deps.supportDirectory, deps.vaultRoot),
  })
  return { ok: true, code: 'ok', message: null }
}

const STALE_MS = 3 * 24 * 60 * 60 * 1000

/**
 * Clears what no longer needs the person, so only live questions stay on Home. A change already in the file is
 * closed as done. One the rules now let through (notes, and task files since 06.12) is written. One whose file
 * moved on, or that could not be matched, closes after three days: its text stays in the history of runs.
 * Deletions, files that steer agents and folders another app keeps are left for the person, however old.
 */
export function settleProposals(deps: RunDeps, now = new Date()): { written: number; closed: number } {
  const vaultId = readVaultId(deps.vaultRoot)
  if (!vaultId) return { written: 0, closed: 0 }
  const store = openRunStore(runsDatabasePath(deps.supportDirectory, vaultId))
  let all: ProposalRecord[]
  try {
    all = store.listProposals()
  } finally {
    store.close()
  }
  // Before 11.12 a suggestion that met a changed file left a note conflict behind, as if the person's edit was
  // kept aside; it was the agent's text, and the suggestion keeps it. Those records go.
  const suggested = new Set(all.filter((item) => item.kind !== 'delete').map((item) => item.afterText))
  for (const record of readAllConflicts(deps.supportDirectory, deps.vaultRoot)) {
    if (record.taskId === null && suggested.has(record.attemptedBody)) removeConflict(deps.supportDirectory, deps.vaultRoot, record.id)
  }
  const pending = all.filter((item) => item.status === 'pending')
  if (pending.length === 0) return { written: 0, closed: 0 }
  const projects = loadWorkspace({ vaultRoot: deps.vaultRoot, supportDirectory: deps.supportDirectory }).projects
  let written = 0
  let closed = 0
  for (const proposal of pending) {
    let current: ReturnType<typeof readFileRevision> = null
    try {
      current = readFileRevision(resolveVaultRelative(deps.vaultRoot, proposal.path))
    } catch {
      current = null
    }
    const close = (message: string | null, status: 'accepted' | 'rejected'): void => {
      const writing = openRunStore(runsDatabasePath(deps.supportDirectory, vaultId))
      try {
        writing.updateProposal(proposal.id, { status, decidedAt: nowIso(now), conflictMessage: message })
      } finally {
        writing.close()
      }
      closed += 1
    }
    if (proposal.kind !== 'delete' && current && current.bytes.toString('utf8') === proposal.afterText) {
      close(null, 'accepted')
      continue
    }
    if (writesAtOnce({ vaultRoot: deps.vaultRoot, supportDirectory: deps.supportDirectory, vaultId, projects, path: proposal.path, kind: proposal.kind, afterText: proposal.afterText }) && acceptProposal(deps, proposal.id).ok) {
      written += 1
      continue
    }
    if (proposal.kind === 'delete' || steersAgents(proposal.path) || sourceOwning(deps.vaultRoot, proposal.path)) continue
    const moved = proposal.kind === 'add' ? current !== null : !current || !proposal.baseRevision || current.revision.sha256 !== proposal.baseRevision.sha256
    const old = now.getTime() - Date.parse(proposal.createdAt) > STALE_MS
    if (old && (moved || !proposal.applicable)) close('Closed: the note changed after the agent suggested this', 'rejected')
  }
  return { written, closed }
}
