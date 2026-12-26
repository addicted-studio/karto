import { join } from 'node:path'
import { DuplicateTaskIdError } from './errors'
import { statusPatch, updateFlowBlock, type FlowFieldPatch } from './frontmatter'
import { readFileRevision } from './revision'
import { assertUniqueTask, scanVault } from './vault-scan'
import { writeAtomic, type AtomicWriteResult } from './write-service'

export interface UpdateTaskOptions {
  vaultRoot: string
  backupsRoot: string
  taskId: string
  patch: FlowFieldPatch
}

export function updateTaskById(options: UpdateTaskOptions): AtomicWriteResult & { path: string } {
  const scan = scanVault(options.vaultRoot)
  const duplicate = scan.duplicates.find((item) => item.id === options.taskId)
  if (duplicate) {
    throw new DuplicateTaskIdError(options.taskId, duplicate.paths)
  }
  const task = assertUniqueTask(scan, options.taskId)
  const absolute = join(options.vaultRoot, task.path)
  const current = readFileRevision(absolute)
  if (!current) {
    throw new Error(`Task file disappeared before save: ${task.path}`)
  }
  const next = updateFlowBlock(current.bytes, options.patch)
  const written = writeAtomic({
    path: absolute,
    contents: next,
    baseRevision: current.revision,
    backupsRoot: options.backupsRoot,
  })
  return { ...written, path: task.path }
}

export function updateTaskStatus(options: {
  vaultRoot: string
  backupsRoot: string
  taskId: string
  status: NonNullable<FlowFieldPatch['status']>
  nowIso: string
}): AtomicWriteResult & { path: string } {
  return updateTaskById({
    vaultRoot: options.vaultRoot,
    backupsRoot: options.backupsRoot,
    taskId: options.taskId,
    patch: statusPatch(options.status, options.nowIso, null),
  })
}
