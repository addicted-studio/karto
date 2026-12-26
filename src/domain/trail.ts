/**
 * A task's trail: where work on it happened. Kept in the task's own Markdown under a `## Trail` heading, one
 * bullet per entry, so it reads in Obsidian and in a terminal as well as in Karto. Karto writes a line when a
 * client's session ends, an agent can add a link with `task_attach_link`, and the user can paste one.
 *
 * Line shape: `- <stamp> · <source> · <text>`, where the text may hold a Markdown link `[label](url)` and a
 * resume command in backticks. Example:
 * `- 2026-11-03 17:30 · Claude Code · session 3f2a… in ~/Karto · 12 calls · resume: \`claude --resume 3f2a…\``
 */

export const TRAIL_HEADING = '## Trail'

export interface TrailEntry {
  stamp: string
  source: string
  text: string
  url: string | null
  label: string | null
  resume: string | null
  /** Zero-based line in the body, for the UI. */
  line: number
}

export interface TrailLine {
  stamp: string
  source: string
  text: string
}

const SEPARATOR = ' · '

export function renderTrailLine(entry: TrailLine): string {
  const clean = (value: string): string => value.replace(/\s+/g, ' ').trim()
  return `- ${clean(entry.stamp)}${SEPARATOR}${clean(entry.source)}${SEPARATOR}${clean(entry.text)}`
}

/** The entries under `## Trail`, in order; an empty list when the task has no trail yet. */
export function parseTrail(body: string): TrailEntry[] {
  const lines = body.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === TRAIL_HEADING)
  if (start < 0) return []
  const entries: TrailEntry[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^#{1,6}\s/.test(line)) break
    const match = /^\s*[-*]\s+(.*)$/.exec(line)
    if (!match) continue
    const parts = (match[1] ?? '').split(SEPARATOR)
    if (parts.length < 2) continue
    const stamp = (parts[0] ?? '').trim()
    const source = (parts[1] ?? '').trim()
    const text = parts.slice(2).join(SEPARATOR).trim()
    const link = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/.exec(text)
    const bare = link ? null : /https?:\/\/[^\s)]+/.exec(text)
    const resume = /resume:\s*`([^`]+)`/.exec(text)
    entries.push({
      stamp,
      source,
      text,
      url: link ? link[2] ?? null : bare ? bare[0] : null,
      label: link ? link[1] ?? null : null,
      resume: resume ? resume[1] ?? null : null,
      line: index,
    })
  }
  return entries
}

/** The body with one more trail line; the `## Trail` section is added at the end when there is none. */
export function appendTrail(body: string, entry: TrailLine): string {
  const newline = body.includes('\r\n') ? '\r\n' : '\n'
  const line = renderTrailLine(entry)
  const lines = body.split(/\r?\n/)
  const start = lines.findIndex((item) => item.trim() === TRAIL_HEADING)
  if (start < 0) {
    const trimmed = body.replace(/\s+$/, '')
    return `${trimmed}${trimmed.length > 0 ? `${newline}${newline}` : ''}${TRAIL_HEADING}${newline}${newline}${line}${newline}`
  }
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,6}\s/.test(lines[index] ?? '')) {
      end = index
      break
    }
  }
  // Insert after the last bullet of the section, keeping a blank line before any following heading.
  let insertAt = end
  while (insertAt > start + 1 && (lines[insertAt - 1] ?? '').trim().length === 0) insertAt -= 1
  const needsGap = insertAt === start + 1
  const addition = needsGap ? ['', line] : [line]
  const next = [...lines.slice(0, insertAt), ...addition, ...lines.slice(insertAt)]
  if (end === lines.length && (next[next.length - 1] ?? '').length > 0) next.push('')
  return next.join(newline)
}

/** The command that reopens a client's session, when the client has one. */
export function resumeCommand(client: string, sessionId: string): string | null {
  if (client === 'claude-code') return `claude --resume ${sessionId}`
  if (client === 'codex') return `codex resume ${sessionId}`
  return null
}

/** A readable stamp for a trail line: local date and time to the minute. */
export function trailStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `~` for the home folder, so a trail line does not carry the user's full path. */
export function shortenHome(path: string, home: string): string {
  if (home.length > 0 && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}`
  return path
}
