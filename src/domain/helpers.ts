import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errorCode } from './fs-error'
import { readFileRevision } from './revision'
import { writeAtomic } from './write-service'
import {
  clampParallelLimit,
  defaultZone,
  isZoneMode,
  type HelperZone,
  emptyObserved,
  isConnectionKind,
  type GrokBinding,
  type HelperRecord,
  type ObservedCapabilities,
} from '../shared/helpers'

export interface HelperFile {
  helpers: HelperRecord[]
  error: string | null
}

export function readHelpers(vaultRoot: string): HelperFile {
  const filePath = join(vaultRoot, '.karto', 'helpers.json')
  let text: string
  try {
    const stat = lstatSync(filePath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { helpers: [], error: '.karto/helpers.json is not a file. Karto did not replace it' }
    }
    text = readFileSync(filePath, 'utf8')
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { helpers: [], error: null }
    return { helpers: [], error: error instanceof Error ? error.message : 'Karto could not read helpers' }
  }
  let value: unknown
  try {
    value = JSON.parse(text) as unknown
  } catch {
    return { helpers: [], error: '.karto/helpers.json is not valid JSON. Karto did not replace it' }
  }
  return parseHelpers(value)
}

export function writeHelpers(vaultRoot: string, helpers: readonly HelperRecord[], backups: string): void {
  const filePath = join(vaultRoot, '.karto', 'helpers.json')
  const current = readFileRevision(filePath)
  writeAtomic({
    path: filePath,
    contents: Buffer.from(`${JSON.stringify(serialize(helpers), null, 2)}\n`, 'utf8'),
    baseRevision: current?.revision ?? null,
    backupsRoot: backups,
  })
}

function parseHelpers(value: unknown): HelperFile {
  if (!isRecord(value) || value.schema !== 1 || !Array.isArray(value.helpers)) {
    return { helpers: [], error: '.karto/helpers.json is not a Karto helper list. Karto did not replace it' }
  }
  const helpers: HelperRecord[] = []
  for (const entry of value.helpers) {
    const helper = parseHelper(entry)
    if (!helper) return { helpers: [], error: '.karto/helpers.json has a helper Karto cannot read. Karto did not replace it' }
    helpers.push(helper)
  }
  return { helpers, error: null }
}

function parseHelper(entry: unknown): HelperRecord | null {
  if (!isRecord(entry)) return null
  if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof entry.role !== 'string') return null
  if (!isConnectionKind(entry.connection)) return null
  if (!Array.isArray(entry.project_ids) || entry.project_ids.some((id) => typeof id !== 'string')) return null
  if (!(entry.working_folder === null || typeof entry.working_folder === 'string')) return null
  if (typeof entry.instructions !== 'string') return null
  if (!(entry.model === null || typeof entry.model === 'string')) return null
  if (typeof entry.created_at !== 'string' || typeof entry.updated_at !== 'string') return null
  // Added in 0.2. Older files have neither field and keep the 0.1 behavior.
  if (entry.parallel_limit !== undefined && typeof entry.parallel_limit !== 'number') return null
  if (entry.auto_pickup !== undefined && typeof entry.auto_pickup !== 'boolean') return null
  const zone = entry.zone === undefined || entry.zone === null ? defaultZone() : parseZone(entry.zone)
  if (!zone) return null
  const grok = entry.grok === undefined || entry.grok === null ? null : parseGrok(entry.grok)
  if (entry.grok !== undefined && entry.grok !== null && !grok) return null
  const observed = entry.observed === undefined || entry.observed === null ? null : parseObserved(entry.observed)
  if (entry.observed !== undefined && entry.observed !== null && !observed) return null
  return {
    id: entry.id,
    name: entry.name,
    role: entry.role,
    connection: entry.connection,
    projectIds: entry.project_ids as string[],
    workingFolder: entry.working_folder,
    instructions: entry.instructions,
    model: entry.model,
    parallelLimit: clampParallelLimit(entry.parallel_limit ?? 1),
    autoPickup: entry.auto_pickup === true,
    grok,
    zone,
    createdAt: entry.created_at,
    updatedAt: entry.updated_at,
    observed,
  }
}

function parseZone(value: unknown): HelperZone | null {
  if (!isRecord(value) || !Array.isArray(value.folders) || value.folders.some((folder) => typeof folder !== 'string')) return null
  if (!isZoneMode(value.mode)) return null
  return { folders: value.folders as string[], mode: value.mode, meetings: value.meetings === true }
}

function parseGrok(value: unknown): GrokBinding | null {
  if (!isRecord(value) || typeof value.bot_name !== 'string') return null
  if (!(value.chat_url === null || value.chat_url === undefined || typeof value.chat_url === 'string')) return null
  return { botName: value.bot_name, chatUrl: typeof value.chat_url === 'string' ? value.chat_url : null }
}

function parseObserved(value: unknown): ObservedCapabilities | null {
  if (!isRecord(value)) return null
  const flags = emptyObserved()
  for (const key of Object.keys(flags) as Array<keyof ObservedCapabilities>) {
    if (typeof value[key] !== 'boolean') return null
    flags[key] = value[key] as boolean
  }
  return flags
}

function serialize(helpers: readonly HelperRecord[]) {
  return {
    schema: 1,
    helpers: helpers.map((helper) => ({
      id: helper.id,
      name: helper.name,
      role: helper.role,
      connection: helper.connection,
      project_ids: helper.projectIds,
      working_folder: helper.workingFolder,
      instructions: helper.instructions,
      model: helper.model,
      parallel_limit: helper.parallelLimit,
      auto_pickup: helper.autoPickup,
      grok: helper.grok ? { bot_name: helper.grok.botName, chat_url: helper.grok.chatUrl } : null,
      zone: { folders: helper.zone.folders, mode: helper.zone.mode, meetings: helper.zone.meetings },
      created_at: helper.createdAt,
      updated_at: helper.updatedAt,
      observed: helper.observed,
    })),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
