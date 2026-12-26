/**
 * The line rule Daisy documents (session-format.md §3.1) and many simple writers share: one `key: value`
 * per line between `---` fences, split at the first colon, surrounding double quotes removed and their
 * `\\` and `\"` escapes undone. Nested YAML is not read; a source that needs it says so in its manifest.
 */
export function readFrontmatter(text: string): Record<string, string> {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return {}
  const fields: Record<string, string> = {}
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!
    if (line.trim() === '---') break
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    if (!key || key in fields) continue
    fields[key] = unquote(line.slice(colon + 1).trim())
  }
  return fields
}

export function unquote(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  return value
}

/** An inline list such as `["Ann", "Bo"]`, or a single value. */
export function listValue(value: string | undefined): string[] {
  if (!value) return []
  const trimmed = value.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return trimmed ? [trimmed] : []
  const out: string[] = []
  const pattern = /"((?:[^"\\]|\\.)*)"|([^,\s][^,]*)/g
  for (const match of trimmed.slice(1, -1).matchAll(pattern)) {
    const item = match[1] !== undefined ? unquote(`"${match[1]}"`) : (match[2] ?? '').trim()
    if (item) out.push(item)
  }
  return out
}

/** The text under one heading, up to the next heading of the same or a higher level. */
export function sectionText(text: string, heading: string): string | null {
  const level = /^#+/.exec(heading)?.[0].length ?? 2
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start < 0) return null
  const out: string[] = []
  for (const line of lines.slice(start + 1)) {
    const depth = /^(#+)\s/.exec(line)?.[1]?.length
    if (depth !== undefined && depth <= level) break
    out.push(line)
  }
  const body = out.join('\n').trim()
  return body.length > 0 ? body : null
}

/** Everything after a heading, to the end of the file. */
export function textAfter(text: string, heading: string): string | null {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === heading)
  if (start < 0) return null
  const body = lines.slice(start + 1).join('\n').trim()
  return body.length > 0 ? body : null
}
