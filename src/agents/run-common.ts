import { sourceOwning } from '../domain/note-save'
import { randomUUID } from 'node:crypto'
import { draftFromTexts, draftsFromUnifiedDiff } from '../domain/review-drafts'
import { readFileRevision, sha256 } from '../domain/revision'
import { resolveVaultRelative } from '../domain/vault-tree'
import { loadWorkspace, setTaskStatus, type WorkspaceOptions } from '../domain/workspace'
import { openRunStore, runsDatabasePath, type RunStore } from '../runs/database'
import { mayWrite, ownerOf } from '../domain/project-files'
import { projectRight } from '../storage/project-rights'
import { acceptProposal } from './run-review'
import type { HelperRecord } from '../shared/helpers'
import type { ProposalRecord, RunRecord, RunStatus } from '../shared/runs'
import { isOpenRun } from '../shared/runs'
import type { RevisionStamp } from '../shared/tasks'
import { isFinished } from '../shared/tasks'
import { nowIso } from '../shared/tasks'
import { readScratchChanges, type ScratchFile } from './scratch'
import type { RunDeps, RunStartResult } from './run-types'

/** Everything an adapter needs to drive one run that the scheduler has just moved to `starting`. */
export interface LaunchWork {
  vaultId: string
  run: RunRecord
  helper: HelperRecord
  scratch: string
  files: ScratchFile[]
  timeoutMs: number
  now: () => Date
  /** Called once, after the run is no longer live. The scheduler starts the next queued run from here. */
  onSettled: () => void
}

export type Launch = (deps: RunDeps, work: LaunchWork) => Promise<RunStartResult>

export function openStore(supportDirectory: string, vaultId: string): RunStore {
  return openRunStore(runsDatabasePath(supportDirectory, vaultId))
}

export function workspaceOptions(deps: RunDeps): WorkspaceOptions {
  return { vaultRoot: deps.vaultRoot, supportDirectory: deps.supportDirectory, now: deps.now?.() }
}

export function patch(supportDirectory: string, vaultId: string, runId: string, fields: Partial<RunRecord>): void {
  const store = openStore(supportDirectory, vaultId)
  try {
    store.updateRun(runId, fields)
  } finally {
    store.close()
  }
}

export function settle(deps: RunDeps, vaultId: string, runId: string, status: RunStatus, errorCode: string | null, errorMessage: string | null, now: () => Date, diverged: boolean): void {
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    const current = store.getRun(runId)
    store.updateRun(runId, {
      status,
      updatedAt: nowIso(now()),
      finishedAt: isOpenRun(status) ? null : nowIso(now()),
      errorCode,
      errorMessage,
      diverged: diverged || current?.diverged === true,
    })
    if (!isOpenRun(status)) store.setPending(runId, null)
  } finally {
    store.close()
  }
}

/** Appends one event, deduplicated by its key, and keeps the agent's public text as the run summary. */
export function recordEvent(deps: RunDeps, vaultId: string, runId: string, key: string, type: string, payload: unknown, now: () => Date, text?: string): boolean {
  const store = openStore(deps.supportDirectory, vaultId)
  try {
    const added = store.appendEvent(runId, key, nowIso(now()), type, payload)
    if (added && text) {
      const run = store.getRun(runId)
      store.updateRun(runId, { summary: `${run?.summary ?? ''}${text}`.slice(-20_000), updatedAt: nowIso(now()) })
    }
    return added
  } finally {
    store.close()
  }
}

export function storeProposals(deps: RunDeps, work: Pick<LaunchWork, 'vaultId' | 'run' | 'scratch' | 'files'>, diffs: string[], agent: string): void {
  const drafts = new Map<string, ReturnType<typeof draftFromTexts>>()
  for (const change of readScratchChanges(work.scratch, work.files)) {
    drafts.set(change.relativePath, draftFromTexts({
      path: change.relativePath,
      before: change.before,
      after: change.after,
      kind: change.kind,
      hash: change.hash,
      revision: change.revision,
      reason: `${agent} edited this in the run folder. Nothing was copied back yet.`,
    }))
  }
  const read = (path: string) => sourceFor(deps.vaultRoot, path, work.files)
  for (const diff of diffs) {
    for (const draft of draftsFromUnifiedDiff(diff, read, `${agent} prepared this change. Nothing was copied back yet.`)) {
      if (!drafts.has(draft.path)) drafts.set(draft.path, draft)
    }
  }
  if (drafts.size === 0) return
  const store = openStore(deps.supportDirectory, work.vaultId)
  try {
    const stamp = nowIso(new Date())
    for (const draft of drafts.values()) {
      const proposal: ProposalRecord = {
        id: randomUUID(),
        runId: work.run.id,
        path: draft.path,
        kind: draft.kind,
        baseHash: draft.baseHash,
        baseRevision: draft.baseRevision,
        beforeText: draft.beforeText,
        afterText: draft.afterText,
        diff: draft.diff,
        reason: draft.reason,
        applicable: draft.applicable,
        status: 'pending',
        createdAt: stamp,
        decidedAt: null,
        conflictMessage: null,
      }
      store.insertProposal(proposal)
    }
  } finally {
    store.close()
  }
}

function sourceFor(vaultRoot: string, path: string, files: readonly ScratchFile[]) {
  const original = files.find((file) => file.relativePath === path)
  if (original) return { text: original.text, hash: original.hash, revision: original.revision }
  try {
    const absolute = resolveVaultRelative(vaultRoot, path)
    const current = readFileRevision(absolute)
    if (!current) return null
    const text = new TextDecoder('utf-8', { fatal: true }).decode(current.bytes)
    const revision: RevisionStamp = { mtimeNs: current.revision.mtimeNs, size: current.revision.size, sha256: current.revision.sha256 }
    return { text, hash: sha256(current.bytes), revision }
  } catch {
    return null
  }
}

/** Moves a succeeded task to Review, or to Done in a project whose agents work on their own. Returns true when the task changed during the run and was left as the user had it. */
export function finishTask(deps: RunDeps, run: RunRecord, status: RunStatus, actor?: string): boolean {
  if (status !== 'succeeded') return false
  const workspace = loadWorkspace(workspaceOptions(deps))
  const task = workspace.tasks.find((item) => item.id === run.taskId)
  if (!task) return true
  const sameBody = task.body.replace(/\r\n/g, '\n') === run.taskBody.replace(/\r\n/g, '\n')
  if (!sameBody || task.title !== run.taskTitle || isFinished(task.status)) return true
  const who = actor ?? workspace.helpers.find((helper) => helper.id === run.helperId)?.name ?? 'An agent'
  const right = projectRight(deps.supportDirectory, run.vaultId, task.projectId)
  let waiting = 0
  const store = openStore(deps.supportDirectory, run.vaultId)
  let proposals: ProposalRecord[]
  try {
    proposals = store.listProposals().filter((item) => item.runId === run.id && item.status === 'pending')
  } finally {
    store.close()
  }
  // The run's changes to notes are written now, where the note's project lets agents change notes.
  for (const proposal of proposals) {
    const owner = ownerOf(workspace.projects, proposal.path)
    const allowed = proposal.kind !== 'delete' && mayWrite(proposal.path) && !sourceOwning(deps.vaultRoot, proposal.path) && ['notes', 'own'].includes(projectRight(deps.supportDirectory, run.vaultId, owner))
    if (!allowed || !acceptProposal(deps, proposal.id).ok) waiting += 1
  }
  return !setTaskStatus({ ...workspaceOptions(deps), actor: who }, task.id, right === 'own' && waiting === 0 ? 'done' : 'review').ok
}

export function markInProgress(deps: RunDeps, taskId: string): void {
  const workspace = loadWorkspace(workspaceOptions(deps))
  const helperId = workspace.tasks.find((item) => item.id === taskId)?.assigneeId ?? null
  const who = workspace.helpers.find((helper) => helper.id === helperId)?.name ?? 'An agent'
  setTaskStatus({ ...workspaceOptions(deps), actor: who }, taskId, 'in_progress')
}

export function buildPrompt(name: string, role: string, instructions: string, title: string, body: string, paths: readonly string[]): string {
  return [
    `You are ${name}, helping with one task.`,
    role.trim() ? `Role: ${role.trim()}` : '',
    instructions.trim() ? `Instructions:\n${instructions.trim()}` : '',
    `Task: ${title}`,
    body.trim(),
    'The working folder contains only the attached files and TASK.md.',
    'Edit the attached files. Do not edit TASK.md.',
    'A chat reply alone is not the result. The user reviews file changes before anything is copied back.',
    paths.length === 0 ? 'No files were attached.' : `Attached files:\n${paths.map((path) => `- ${path}`).join('\n')}`,
  ].filter((line) => line.length > 0).join('\n')
}
