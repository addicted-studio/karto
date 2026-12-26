import { applyUnifiedDiff, parseUnifiedDiff, safeDiffPath, unifiedDiff } from './unified-diff'
import type { RevisionStamp } from '../shared/tasks'

export interface ProposalDraft {
  path: string
  kind: 'update' | 'add' | 'delete'
  baseHash: string
  baseRevision: RevisionStamp | null
  beforeText: string
  afterText: string
  diff: string
  reason: string
  applicable: boolean
}

export interface SourceFile {
  text: string
  hash: string
  revision: RevisionStamp | null
}

export function draftsFromUnifiedDiff(
  diff: string,
  read: (path: string) => SourceFile | null,
  reason: string,
): ProposalDraft[] {
  const drafts: ProposalDraft[] = []
  for (const file of parseUnifiedDiff(diff)) {
    const path = safeDiffPath(file.newPath) ?? safeDiffPath(file.oldPath)
    if (!path || path === 'TASK.md') continue
    const source = read(path)
    const before = source?.text ?? ''
    const isAdd = file.oldPath === null && file.newPath !== null
    const isDelete = file.newPath === null && file.oldPath !== null
    if (isDelete && source) {
      drafts.push({
        path,
        kind: 'delete',
        baseHash: source.hash,
        baseRevision: source.revision,
        beforeText: before,
        afterText: '',
        diff: file.raw,
        reason,
        applicable: true,
      })
      continue
    }
    if (!source && !isAdd) {
      drafts.push(unmatched(path, file.raw, reason))
      continue
    }
    const applied = applyUnifiedDiff(isAdd ? '' : before, file)
    if (!applied.ok) {
      drafts.push(unmatched(path, file.raw, reason, source))
      continue
    }
    drafts.push({
      path,
      kind: source ? 'update' : 'add',
      baseHash: source?.hash ?? '',
      baseRevision: source?.revision ?? null,
      beforeText: before,
      afterText: applied.text,
      diff: file.raw,
      reason,
      applicable: true,
    })
  }
  return drafts
}

export function draftFromTexts(input: {
  path: string
  before: string
  after: string
  kind: 'update' | 'add' | 'delete'
  hash: string
  revision: RevisionStamp | null
  reason: string
}): ProposalDraft {
  return {
    path: input.path,
    kind: input.kind,
    baseHash: input.hash,
    baseRevision: input.revision,
    beforeText: input.before,
    afterText: input.after,
    diff: unifiedDiff(input.path, input.before, input.after),
    reason: input.reason,
    applicable: true,
  }
}

function unmatched(path: string, diff: string, reason: string, source?: SourceFile | null): ProposalDraft {
  return {
    path,
    kind: 'update',
    baseHash: source?.hash ?? '',
    baseRevision: source?.revision ?? null,
    beforeText: source?.text ?? '',
    afterText: source?.text ?? '',
    diff,
    reason: `${reason} Karto could not match this diff to the file, so Accept stays off`,
    applicable: false,
  }
}
