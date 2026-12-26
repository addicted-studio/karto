import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from 'yaml'
import { FrontmatterError } from './errors'
import { splitFrontmatter, type FrontmatterSplit } from './frontmatter-split'

export { splitFrontmatter, type FrontmatterSplit }

export type FlowScalar = string | number | boolean | null

export interface FlowFieldPatch {
  title?: string
  area?: 'work' | 'personal'
  project_id?: string | null
  parent_id?: string | null
  status?: 'backlog' | 'in_progress' | 'review' | 'done' | 'archived'
  assignee_id?: string | null
  priority?: 'p0' | 'p1' | 'p2' | 'p3'
  important?: boolean
  due_date?: string | null
  inbox?: boolean
  updated_at?: string
  completed_at?: string | null
}

const REFUSED_KEYS = new Set(['id', 'schema', 'kind'])


export function decodeUtf8Strict(bytes: Buffer): string {
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text, 'utf8'))) {
    throw new FrontmatterError('File is not valid UTF-8. It was not rewritten', 'not_utf8')
  }
  return text
}


export function updateFlowBlock(original: Buffer, patch: FlowFieldPatch): Buffer {
  const source = decodeUtf8Strict(original)
  const split = splitFrontmatter(source)
  if (!split) {
    throw new FrontmatterError('No YAML frontmatter. The file was not rewritten', 'no_frontmatter')
  }
  const yaml = patchFlowYaml(split.yaml, patch)
  return Buffer.from(split.bom + split.open + yaml + split.rest, 'utf8')
}

export function readFlowId(bytes: Buffer): { id: string | null; error?: string } {
  let source: string
  try {
    source = decodeUtf8Strict(bytes)
  } catch (error) {
    return { id: null, error: error instanceof Error ? error.message : String(error) }
  }
  const split = splitFrontmatter(source)
  if (!split) return { id: null }
  const doc = parseDocument(split.yaml, { uniqueKeys: true })
  if (doc.errors.length > 0) {
    // Broken YAML in a note that never had a flow block is Obsidian's business, not a problem to show;
    // the note still reads and opens. Only a task file with broken YAML is reported.
    if (!/^(?:karto|flow):/m.test(split.yaml)) return { id: null }
    return { id: null, error: doc.errors.map((item) => item.message).join('; ') }
  }
  if (!isMap(doc.contents)) return { id: null }
  const flow = flowMap(doc.contents)
  if (!flow) return { id: null }
  const idPair = findPair(flow, 'id')
  if (!idPair || !isScalar(idPair.value)) return { id: null }
  const value = idPair.value.value
  return { id: value == null ? null : String(value) }
}

function patchFlowYaml(yamlSource: string, patch: FlowFieldPatch): string {
  const doc = parseDocument(yamlSource, { keepSourceTokens: true, uniqueKeys: true })
  if (doc.errors.length > 0) {
    throw new FrontmatterError(
      `Invalid YAML: ${doc.errors.map((item) => item.message).join('; ')}`,
      'invalid_yaml',
    )
  }
  if (!isMap(doc.contents)) {
    throw new FrontmatterError('Frontmatter is not a mapping. The file was not rewritten', 'invalid_yaml')
  }
  const flow = flowMap(doc.contents)
  if (!flow) {
    throw new FrontmatterError('No flow block. The file was not rewritten', 'no_flow_block')
  }

  const entries = Object.entries(patch).filter((entry): entry is [string, FlowScalar] => entry[1] !== undefined)
  for (const [key] of entries) {
    if (REFUSED_KEYS.has(key)) {
      throw new FrontmatterError(`Refusing to change flow.${key}`, 'refused_key')
    }
  }

  const edits: Array<{ start: number; end: number; text: string }> = []
  const missing: Array<[string, FlowScalar]> = []
  for (const [key, value] of entries) {
    const pair = findPair(flow, key)
    if (!pair) {
      missing.push([key, value])
      continue
    }
    if (!pair.value || !isScalar(pair.value) || !pair.value.range) {
      throw new FrontmatterError(`flow.${key} is not a scalar with a source range`, 'flow_value_not_scalar')
    }
    const [start, valueEnd] = pair.value.range
    const originalToken = yamlSource.slice(start, valueEnd)
    edits.push({ start, end: valueEnd, text: formatLike(originalToken, value) })
  }

  if (missing.length > 0) {
    edits.push(insertMissing(yamlSource, flow, missing))
  }

  edits.sort((left, right) => right.start - left.start)
  let next = yamlSource
  for (const edit of edits) {
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
  }
  return next
}

function flowMap(root: YAMLMap): YAMLMap | null {
  // Karto was called Flow: tasks written then keep their `flow:` block, new ones get `karto:`. A `bloom:` block is not Karto's.
  const pair = findPair(root, 'karto') ?? findPair(root, 'flow')
  if (!pair || !isMap(pair.value)) return null
  return pair.value
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((item) => scalarKey(item) === key)
}

function scalarKey(pair: Pair): string | null {
  if (isScalar(pair.key) && (typeof pair.key.value === 'string' || typeof pair.key.value === 'number')) {
    return String(pair.key.value)
  }
  return null
}

function formatLike(originalToken: string, value: FlowScalar): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  const trimmed = originalToken.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return JSON.stringify(value)
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return `'${value.replaceAll("'", "''")}'`
  if (isPlainSafe(value)) return value
  return JSON.stringify(value)
}

function formatNew(value: FlowScalar): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (isPlainSafe(value)) return value
  return JSON.stringify(value)
}

function isPlainSafe(value: string): boolean {
  return /^[A-Za-z0-9_./+-]+$/.test(value) && !/^(true|false|null|yes|no|on|off)$/i.test(value)
}

function insertMissing(
  yamlSource: string,
  flow: YAMLMap,
  missing: Array<[string, FlowScalar]>,
): { start: number; end: number; text: string } {
  const newline = yamlSource.includes('\r\n') ? '\r\n' : '\n'
  const indent = flowIndent(yamlSource, flow)
  const anchor = flow.range?.[2]
  if (anchor == null) {
    throw new FrontmatterError('The flow block has no source range', 'flow_not_map')
  }
  const lines = missing.map(([key, value]) => `${indent}${key}: ${formatNew(value)}${newline}`).join('')
  return { start: anchor, end: anchor, text: lines }
}

function flowIndent(yamlSource: string, flow: YAMLMap): string {
  const first = flow.items[0]
  const key = first?.key
  if (!key || !isScalar(key) || !key.range) return '  '
  const start = key.range[0]
  const lineStart = yamlSource.lastIndexOf('\n', start - 1) + 1
  const prefix = yamlSource.slice(lineStart, start)
  return /^ +$/.test(prefix) ? prefix : '  '
}

export function statusPatch(
  status: NonNullable<FlowFieldPatch['status']>,
  nowIso: string,
  completedAt: string | null,
): FlowFieldPatch {
  // Archived is done and put away: when it was done is kept.
  if (status === 'done' || status === 'archived') {
    return { status, updated_at: nowIso, completed_at: completedAt ?? nowIso }
  }
  return { status, updated_at: nowIso, completed_at: null }
}
