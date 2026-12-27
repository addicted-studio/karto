import { lstat, mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errorCode, errorMessage } from '../domain/fs-error'
import type { VaultPrompt, VaultPromptAction, VaultState } from '../shared/ipc'
import { canonicalVaultChoice, inspectVaultPath } from './vault-access'

export type VaultPlan =
  | {
      kind: 'use'
      path: string
      reason: 'named-flow' | 'marker' | 'enclosing'
      notice: string
    }
  | {
      kind: 'prompt'
      childPath: string
      prompt: VaultPrompt
    }
  | {
      kind: 'unavailable'
      state: Exclude<VaultState, 'none' | 'ready'>
      path: string
      message: string | null
    }
  | {
      kind: 'blocked'
      path: string
      message: string
    }

export type FlowFolderResult =
  | { ok: true; created: boolean; path: string }
  | { ok: false; code: 'denied' | 'not_directory' | 'nested' | 'missing' | 'error'; message: string }

const SKIP_DESCENT = new Set(['.git', 'node_modules', '.obsidian', '.karto', '.flow'])
const SCAN_LIMIT = 8000

export function isFlowName(name: string): boolean {
  const folded = name.normalize('NFC').toLowerCase()
  // Karto was called Flow: a notes folder named either way is the one.
  return folded === 'karto' || folded === 'flow'
}

export function noticeForChosen(path: string): string {
  return `Using ${path}. Karto opened this folder as it is and did not create a new folder`
}

export function noticeForStart(path: string, created: boolean): string | null {
  // The person has just read where the folder goes and pressed the button for it.
  return created ? null : `Using ${path}, which was already there`
}

export function noticeForChild(path: string, created: boolean): string {
  if (created) return `Using ${path}. Karto created this folder inside the one you chose`
  return `Using ${path}. This folder was already there, so Karto opened it and did not create another one`
}

export async function planVaultFolder(input: string): Promise<VaultPlan> {
  const chosen = canonicalVaultChoice(input)
  const inspection = await inspectVaultPath(chosen)
  if (inspection.state !== 'ready') {
    return { kind: 'unavailable', state: inspection.state, path: inspection.path, message: inspection.message }
  }

  const enclosing = await findEnclosingVault(chosen)
  if (enclosing) {
    if (enclosing.path === chosen) {
      return {
        kind: 'use',
        path: chosen,
        reason: enclosing.reason,
        notice: noticeForSelf(enclosing.reason, chosen),
      }
    }
    return {
      kind: 'use',
      path: enclosing.path,
      reason: 'enclosing',
      notice: `Using ${enclosing.path}. The folder you chose is inside this vault, so Karto opened the existing vault and did not create a nested one`,
    }
  }

  const notes = await classifyContents(chosen)
  const child = await resolveFlowChild(chosen)
  if (notes.hasMarkdown || notes.hasObsidian) {
    return { kind: 'prompt', childPath: child.path, prompt: notesPrompt(chosen, child, notes) }
  }
  if (child.kind === 'directory' || child.kind === 'missing') {
    return { kind: 'prompt', childPath: child.path, prompt: childPrompt(chosen, child.path, child.kind === 'directory') }
  }
  return { kind: 'blocked', path: child.path, message: child.message }
}

export async function createFlowFolder(folderPath: string): Promise<FlowFolderResult> {
  const parent = dirname(folderPath)
  const name = basename(folderPath)
  if (isFlowName(basename(parent)) && isFlowName(name)) {
    return {
      ok: false,
      code: 'nested',
      message: `Karto will not create ${folderPath}. That would put a Karto folder inside a folder that is already named Karto`,
    }
  }
  try {
    const stat = await lstat(folderPath)
    if (stat.isSymbolicLink()) {
      return { ok: false, code: 'not_directory', message: `${folderPath} is a symbolic link. Karto did not use it and did not save a folder` }
    }
    if (stat.isDirectory()) return { ok: true, created: false, path: folderPath }
    return { ok: false, code: 'not_directory', message: `${folderPath} is a file. Karto did not replace it and did not save a folder` }
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT') return fromCreateError(folderPath, error, 'read')
  }
  try {
    await mkdir(folderPath)
    return { ok: true, created: true, path: folderPath }
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      try {
        const stat = await lstat(folderPath)
        if (stat.isDirectory() && !stat.isSymbolicLink()) return { ok: true, created: false, path: folderPath }
      } catch (statError) {
        return fromCreateError(folderPath, statError, 'read')
      }
    }
    if (errorCode(error) === 'ENOENT') {
      return {
        ok: false,
        code: 'missing',
        message: `Karto could not create ${folderPath} because its parent folder is missing. Nothing was saved`,
      }
    }
    return fromCreateError(folderPath, error, 'create')
  }
}

function noticeForSelf(reason: 'named-flow' | 'marker', path: string): string {
  if (reason === 'named-flow') {
    return `Using ${path}. This folder is named Karto, so Karto opened it as the vault and did not create another folder inside it`
  }
  return `Using ${path}. This folder already has a .karto marker, so Karto opened it as the vault`
}

async function findEnclosingVault(start: string): Promise<{ path: string; reason: 'named-flow' | 'marker' } | null> {
  let current = start
  const seen = new Set<string>()
  while (!seen.has(current)) {
    seen.add(current)
    if (isFlowName(basename(current))) return { path: current, reason: 'named-flow' }
    if (await hasFlowMarker(current)) return { path: current, reason: 'marker' }
    const parent = dirname(current)
    if (parent === current) return null
    current = parent
  }
  return null
}

async function hasFlowMarker(directory: string): Promise<boolean> {
  try {
    await lstat(join(directory, '.karto'))
    return true
  } catch {
    return false
  }
}

async function classifyContents(root: string): Promise<{ hasMarkdown: boolean; hasObsidian: boolean }> {
  let hasMarkdown = false
  let hasObsidian = false
  let seen = 0
  const stack = [root]
  while (stack.length > 0 && seen < SCAN_LIMIT && !(hasMarkdown && hasObsidian)) {
    const current = stack.pop()
    if (!current) break
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      seen += 1
      if (entry.name === '.obsidian') hasObsidian = true
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        // Notes that already live in a Karto folder belong to that folder. They
        // should not make the parent look like a separate notes vault.
        if (!SKIP_DESCENT.has(entry.name) && !isFlowName(entry.name)) stack.push(join(current, entry.name))
        continue
      }
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) hasMarkdown = true
      if (hasMarkdown && hasObsidian) break
    }
  }
  return { hasMarkdown, hasObsidian }
}

type ChildResolution =
  | { kind: 'missing'; path: string }
  | { kind: 'directory'; path: string }
  | { kind: 'file'; path: string; message: string }
  | { kind: 'link'; path: string; message: string }
  | { kind: 'denied'; path: string; message: string }
  | { kind: 'error'; path: string; message: string }

async function resolveFlowChild(parent: string): Promise<ChildResolution> {
  const createdPath = join(parent, 'Karto')
  let entries
  try {
    entries = await readdir(parent, { withFileTypes: true })
  } catch (error) {
    return { kind: 'denied', path: createdPath, message: deniedMessage(createdPath, error, 'read') }
  }
  const matches = entries.filter((entry) => isFlowName(entry.name))
  const match = matches.find((entry) => entry.name === 'Karto') ?? matches[0]
  if (!match) return { kind: 'missing', path: createdPath }
  const path = join(parent, match.name)
  if (match.isSymbolicLink()) {
    return { kind: 'link', path, message: `${path} is a symbolic link. Karto did not use it and did not save a folder` }
  }
  if (match.isDirectory()) return { kind: 'directory', path }
  return { kind: 'file', path, message: `${path} is a file. Karto did not replace it and did not save a folder` }
}

function notesPrompt(
  chosen: string,
  child: ChildResolution,
  notes: { hasMarkdown: boolean; hasObsidian: boolean },
): VaultPrompt {
  const why = notes.hasMarkdown && notes.hasObsidian
    ? 'It already contains Markdown notes and an Obsidian library (.obsidian)'
    : notes.hasObsidian
      ? 'It already contains an Obsidian library (.obsidian)'
      : 'It already contains Markdown notes'
  const childDetail = childOffer(chosen, child)
  const actions: VaultPromptAction[] = [
    {
      id: 'use-chosen',
      label: 'Use this folder as is',
      path: chosen,
      detail: `Karto will open ${chosen} and will not create a new folder`,
      primary: true,
    },
  ]
  if (child.kind === 'directory' || child.kind === 'missing') {
    actions.push({
      id: 'use-child',
      label: 'Create Karto folder inside',
      path: child.path,
      detail: childDetail,
      primary: false,
    })
  }
  const childSentence = child.kind === 'directory'
    ? `Or create a Karto folder inside it and use ${child.path}, which is already there`
    : child.kind === 'missing'
      ? `Or create a Karto folder inside it and use ${child.path}`
      : child.message
  return {
    summary: 'This folder already has notes',
    detail: `You chose ${chosen}. ${why} Use this folder as the vault, or create a Karto folder inside it. Using this folder as it is is the default. ${childSentence}`,
    chosenPath: chosen,
    defaultAction: 'use-chosen',
    actions,
  }
}

function childOffer(chosen: string, child: ChildResolution): string {
  if (child.kind === 'directory') {
    return `Karto will open ${child.path}. That folder is already there. Notes in ${chosen} stay where they are`
  }
  if (child.kind === 'missing') {
    return `Karto will create ${child.path} and open it. Notes in ${chosen} stay where they are`
  }
  return child.message
}

function childPrompt(chosen: string, childPath: string, exists: boolean): VaultPrompt {
  const detail = exists
    ? `You chose ${chosen}. Karto will use ${childPath}. That folder is already there, so nothing new will be created`
    : `You chose ${chosen}. Karto will create ${childPath} and use that folder as the vault`
  return {
    summary: exists ? 'Karto will use this folder' : 'Karto will create a folder',
    detail,
    chosenPath: chosen,
    defaultAction: 'use-child',
    actions: [
      {
        id: 'use-child',
        label: exists ? 'Use this folder' : 'Create and use this folder',
        path: childPath,
        detail,
        primary: true,
      },
    ],
  }
}

function fromCreateError(folderPath: string, error: unknown, verb: 'read' | 'create'): FlowFolderResult {
  const code = errorCode(error)
  if (code === 'EACCES' || code === 'EPERM') {
    return { ok: false, code: 'denied', message: deniedMessage(folderPath, error, verb) }
  }
  if (code === 'ENOTDIR') {
    return { ok: false, code: 'not_directory', message: `${folderPath} is not a folder. Karto did not save it` }
  }
  return { ok: false, code: 'error', message: errorMessage(error) }
}

function deniedMessage(folderPath: string, _error: unknown, verb: 'read' | 'create'): string {
  if (verb === 'create') {
    return `Karto could not create ${folderPath}. Permission was denied. Nothing was saved`
  }
  return `Karto could not read ${folderPath}. Permission was denied. Nothing was saved`
}
