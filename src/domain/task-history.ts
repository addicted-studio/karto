/**
 * A task's history: who made it and who changed what. Kept in the task's own `flow:` block as a list of
 * plain lines, so it travels with the file, reads in any editor, and never meets the text the person is typing.
 *
 * Line shape: `<stamp> · <who> · <what>`. `<what>` is `created`, or changes separated by `; `:
 * `status: backlog → review; priority: p2 → p1; text`. Example:
 *
 *   history:
 *     - "2026-11-16 12:00 · Claude Code (Assistant) · created"
 *     - "2026-11-16 23:20 · Me · status: review → done"
 *
 * An agent that writes the file itself adds its own line. A file with no history may still name its author in
 * `created_by`.
 */
import { isMap, isScalar, isSeq, parseDocument, type Pair, type YAMLMap } from 'yaml'
import type { HistoryEntry } from '../shared/workspace'
import { decodeUtf8Strict, splitFrontmatter, type FlowFieldPatch } from './frontmatter'

export const HISTORY_KEY = 'history'
export const CREATED = 'created'
/** Changes by the same author this close together fold into one line. */
export const MERGE_MINUTES = 30

const SEPARATOR = ' · '
const ARROW = ' → '

export type { HistoryEntry }

export interface HistoryNames {
  project: (id: string | null) => string
  helper: (id: string | null) => string
  task: (id: string | null) => string
}

/** What a task was before a change; the fields a line can name. */
export interface HistoryBefore {
  title: string
  area: string | null
  projectId: string | null
  parentId: string | null
  status: string
  assigneeId: string | null
  priority: string
  important: boolean
  dueDate: string | null
  inbox: boolean
}

function clean(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/ · /g, ' - ').replace(/;/g, ',').trim()
}

function short(value: string): string {
  const text = clean(value)
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

export function renderHistoryLine(entry: HistoryEntry): string {
  return `${clean(entry.stamp)}${SEPARATOR}${clean(entry.who)}${SEPARATOR}${entry.what.replace(/\s+/g, ' ').trim()}`
}

export function parseHistoryLine(line: string): HistoryEntry | null {
  const parts = line.split(SEPARATOR)
  if (parts.length < 3) return null
  const stamp = (parts[0] ?? '').trim()
  const who = (parts[1] ?? '').trim()
  const what = parts.slice(2).join(SEPARATOR).trim()
  if (!stamp || !who || !what) return null
  return { stamp, who, what }
}

/** The changes a patch makes, in words; empty when it changes nothing a person would name. */
export function describeChange(before: HistoryBefore, patch: FlowFieldPatch, bodyChanged: boolean, names: HistoryNames): string[] {
  const items: string[] = []
  const change = (key: string, from: string, to: string): void => {
    if (from !== to) items.push(`${key}: ${short(from)}${ARROW}${short(to)}`)
  }
  if (patch.status !== undefined) change('status', before.status, patch.status)
  if (patch.title !== undefined && patch.title !== before.title) items.push('title')
  if (patch.priority !== undefined) change('priority', before.priority, patch.priority)
  if (patch.area !== undefined) change('area', before.area ?? 'none', patch.area)
  if (patch.project_id !== undefined) change('project', names.project(before.projectId), names.project(patch.project_id))
  if (patch.parent_id !== undefined) change('part of', names.task(before.parentId), names.task(patch.parent_id))
  if (patch.assignee_id !== undefined) change('agent', names.helper(before.assigneeId), names.helper(patch.assignee_id))
  if (patch.due_date !== undefined) change('due', before.dueDate ?? 'none', patch.due_date ?? 'none')
  if (patch.important !== undefined) change('important', before.important ? 'yes' : 'no', patch.important ? 'yes' : 'no')
  if (patch.inbox !== undefined) change('inbox', before.inbox ? 'needs sorting' : 'sorted', patch.inbox ? 'needs sorting' : 'sorted')
  if (bodyChanged) items.push('text')
  return items
}

/** One line's changes with more of them folded in: a field changed twice reads `a → b → c`, a bare word is kept once. */
export function mergeWhat(previous: string, items: readonly string[]): string {
  const merged = previous.split('; ').map((item) => item.trim()).filter((item) => item.length > 0)
  for (const item of items) {
    const colon = item.indexOf(': ')
    if (colon < 0) {
      if (!merged.includes(item)) merged.push(item)
      continue
    }
    const key = item.slice(0, colon)
    const index = merged.findIndex((existing) => existing.startsWith(`${key}: `))
    if (index < 0) {
      merged.push(item)
      continue
    }
    const to = item.slice(item.lastIndexOf(ARROW) + ARROW.length)
    const existing = merged[index]!
    if (!existing.endsWith(`${ARROW}${to}`)) merged[index] = `${existing}${ARROW}${to}`
  }
  return merged.join('; ')
}

function minutesBetween(earlier: string, later: string): number | null {
  const read = (stamp: string): number | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(stamp)
    if (!match) return null
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])).getTime()
  }
  const from = read(earlier)
  const to = read(later)
  if (from === null || to === null) return null
  return (to - from) / 60_000
}

function findPair(map: YAMLMap, key: string): Pair | undefined {
  return map.items.find((item) => isScalar(item.key) && String(item.key.value) === key)
}

/**
 * The file with one more history line, or with the last line widened when the same author changed the task
 * a moment ago. A history written in a shape this does not recognize is left exactly as it is, and so is the file.
 */
export function appendFlowHistory(original: Buffer, entry: { stamp: string; who: string; items: readonly string[] }): Buffer {
  if (entry.items.length === 0) return original
  const source = decodeUtf8Strict(original)
  const split = splitFrontmatter(source)
  if (!split) return original
  const yaml = split.yaml
  const doc = parseDocument(yaml, { keepSourceTokens: true, uniqueKeys: true })
  if (doc.errors.length > 0 || !isMap(doc.contents)) return original
  const flowPair = findPair(doc.contents, 'karto') ?? findPair(doc.contents, 'flow')
  if (!flowPair || !isMap(flowPair.value)) return original
  const flow = flowPair.value
  const newline = yaml.includes('\r\n') ? '\r\n' : '\n'
  const fresh = (what: string): string => JSON.stringify(renderHistoryLine({ stamp: entry.stamp, who: entry.who, what }))
  const put = (start: number, end: number, text: string): Buffer => Buffer.from(split.bom + split.open + yaml.slice(0, start) + text + yaml.slice(end) + split.rest, 'utf8')
  const pair = findPair(flow, HISTORY_KEY)
  if (!pair) {
    const anchor = flow.range?.[2]
    if (anchor == null) return original
    const firstKey = flow.items[0]?.key
    let indent = '  '
    if (firstKey && isScalar(firstKey) && firstKey.range) {
      const lineStart = yaml.lastIndexOf('\n', firstKey.range[0] - 1) + 1
      const prefix = yaml.slice(lineStart, firstKey.range[0])
      if (/^ +$/.test(prefix)) indent = prefix
    }
    const lead = anchor > 0 && yaml[anchor - 1] !== '\n' ? newline : ''
    return put(anchor, anchor, `${lead}${indent}${HISTORY_KEY}:${newline}${indent}  - ${fresh(entry.items.join('; '))}${newline}`)
  }
  if (!isSeq(pair.value) || pair.value.flow === true || pair.value.items.length === 0) return original
  const last = pair.value.items[pair.value.items.length - 1]
  if (!isScalar(last) || !last.range || typeof last.value !== 'string') return original
  const [start, valueEnd] = last.range
  const previous = parseHistoryLine(last.value)
  const gap = previous ? minutesBetween(previous.stamp, entry.stamp) : null
  if (previous && previous.who === clean(entry.who) && previous.what !== CREATED && !entry.items.includes(CREATED) && gap !== null && gap >= 0 && gap <= MERGE_MINUTES) {
    return put(start, valueEnd, fresh(mergeWhat(previous.what, entry.items)))
  }
  const lineStart = yaml.lastIndexOf('\n', start - 1) + 1
  const lead = /^(\s*)-\s+$/.exec(yaml.slice(lineStart, start))
  if (!lead) return original
  const lineEnd = yaml.indexOf('\n', valueEnd)
  const at = lineEnd < 0 ? yaml.length : lineEnd + 1
  return put(at, at, `${lineEnd < 0 ? newline : ''}${lead[1]}- ${fresh(entry.items.join('; '))}${newline}`)
}
