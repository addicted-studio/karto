/**
 * Quick capture: one line typed anywhere becomes a note in `inbox/` or, with a `!` in front, a task in the
 * Inbox. And the day's list: what a person should see first thing, computed from the tasks, never stored.
 */
import type { Priority, TaskRecord } from '../shared/tasks'
import { isFinished } from '../shared/tasks'

export const CAPTURE_FOLDER = 'inbox'

export type Capture =
  | { kind: 'note'; text: string }
  | { kind: 'task'; title: string; priority: Priority; important: boolean; projectId: string | null; assigneeId: string | null; area: 'work' | 'personal' | null; dueDate: string | null }

/** The names a line may point at: the folder's projects and its agents. */
export interface CaptureNames {
  projects: readonly { id: string; name: string }[]
  helpers: readonly { id: string; name: string }[]
}

const NO_NAMES: CaptureNames = { projects: [], helpers: [] }

/**
 * `!Call the bank` → a task. `!!` makes it important, `!0`…`!3` sets the priority. `task:` and `задача:`
 * work the same way. Anything else is a note, as typed.
 *
 * A task line may also say where it goes: `#Project`, `@Agent`, `/personal` or `/work`, `/due friday`.
 * Any of these makes the line a task without the `!`. A `#word` that names no project stays in the text,
 * so a note with a hashtag is still a note.
 */
export function parseCapture(line: string, names: CaptureNames = NO_NAMES, now: Date = new Date()): Capture | null {
  const text = line.replace(/\r/g, '').trim()
  if (text.length === 0) return null
  let priority: Priority = 'p2'
  let important = false
  let rest = text
  let task = false
  const bang = /^(!{1,2})([0-3])?\s*(.*)$/s.exec(text)
  const word = /^(?:task|todo|задача|дело)\s*:\s*(.+)$/is.exec(text)
  if (bang) {
    task = true
    rest = bang[3] ?? ''
    if (bang[2]) priority = `p${bang[2]}` as Priority
    important = bang[1] === '!!'
  } else if (word) {
    task = true
    rest = word[1] ?? ''
  }
  const first = firstLine(rest)
  const marks = readMarks(first, names, now)
  if (!task && !marks.found) return { kind: 'note', text }
  const title = marks.title
  if (title.length === 0) return null
  return { kind: 'task', title, priority, important, projectId: marks.projectId, assigneeId: marks.assigneeId, area: marks.area, dueDate: marks.dueDate }
}

interface Marks { title: string; projectId: string | null; assigneeId: string | null; area: 'work' | 'personal' | null; dueDate: string | null; found: boolean }

const AREA_WORDS: Record<string, 'work' | 'personal'> = { personal: 'personal', личное: 'personal', личная: 'personal', work: 'work', работа: 'work', рабочее: 'work' }

/** Takes `#Project`, `@Agent`, `/personal`, `/work` and `/due …` out of a line. A mark counts only at the start or after a space. */
function readMarks(line: string, names: CaptureNames, now: Date): Marks {
  const marks: Marks = { title: line, projectId: null, assigneeId: null, area: null, dueDate: null, found: false }
  const byLength = <T extends { name: string }>(list: readonly T[]): T[] => [...list].filter((item) => item.name.trim().length > 0).sort((a, b) => b.name.length - a.name.length)
  const lower = (value: string): string => value.toLocaleLowerCase()
  let out = ''
  let at = 0
  while (at < line.length) {
    const char = line[at]!
    const opens = (char === '#' || char === '@' || char === '/') && (at === 0 || /\s/.test(line[at - 1]!))
    if (!opens) { out += char; at += 1; continue }
    const after = line.slice(at + 1)
    const ends = (length: number): boolean => length === after.length || /[\s,.;:!?)]/.test(after[length]!)
    if (char === '#' || char === '@') {
      // The longest name wins, so "Deep Line" is not cut at "Deep".
      const list = byLength(char === '#' ? names.projects : names.helpers)
      const hit = list.find((item) => lower(after).startsWith(lower(item.name)) && ends(item.name.length))
      if (hit) {
        if (char === '#') marks.projectId = hit.id
        else marks.assigneeId = hit.id
        marks.found = true
        at += 1 + hit.name.length
        continue
      }
    } else {
      const command = /^([\p{L}]+)/u.exec(after)?.[1] ?? ''
      const area = AREA_WORDS[lower(command)]
      if (area && ends(command.length)) {
        marks.area = area
        marks.found = true
        at += 1 + command.length
        continue
      }
      if (/^(due|срок|до)$/i.test(command) && /\s/.test(after[command.length] ?? '')) {
        const due = readDue(after.slice(command.length).trimStart(), now)
        if (due) {
          marks.dueDate = due.date
          marks.found = true
          at += 1 + command.length + (after.slice(command.length).length - after.slice(command.length).trimStart().length) + due.length
          continue
        }
      }
    }
    out += char
    at += 1
  }
  marks.title = out.replace(/\s+/g, ' ').trim()
  return marks
}

const WEEKDAYS: [RegExp, number][] = [
  [/^(sun|sunday|вс|воскресенье)$/i, 0], [/^(mon|monday|пн|понедельник)$/i, 1], [/^(tue|tues|tuesday|вт|вторник)$/i, 2], [/^(wed|wednesday|ср|среда|среду)$/i, 3],
  [/^(thu|thur|thurs|thursday|чт|четверг)$/i, 4], [/^(fri|friday|пт|пятница|пятницу)$/i, 5], [/^(sat|saturday|сб|суббота|субботу)$/i, 6],
]
const MONTHS: [RegExp, number][] = [
  [/^(jan|january|янв|января|январь)$/i, 0], [/^(feb|february|фев|февраля|февраль)$/i, 1], [/^(mar|march|мар|марта|март)$/i, 2], [/^(apr|april|апр|апреля|апрель)$/i, 3],
  [/^(may|мая|май)$/i, 4], [/^(jun|june|июн|июня|июнь)$/i, 5], [/^(jul|july|июл|июля|июль)$/i, 6], [/^(aug|august|авг|августа|август)$/i, 7],
  [/^(sep|sept|september|сен|сентября|сентябрь)$/i, 8], [/^(oct|october|окт|октября|октябрь)$/i, 9], [/^(nov|november|ноя|ноября|ноябрь)$/i, 10], [/^(dec|december|дек|декабря|декабрь)$/i, 11],
]

/**
 * A date said in words at the start of `text`: today, tomorrow, a weekday, "in 3 days", "25 nov", "25.11",
 * 2026-11-25. Returns the date and how many characters said it. A weekday is the next such day, never today.
 */
export function readDue(text: string, now: Date): { date: string; length: number } | null {
  const words = text.split(/\s+/).filter((word) => word.length > 0).slice(0, 3).map((word) => word.replace(/[,.;]+$/, ''))
  const span = (count: number): number => {
    let at = 0
    for (let index = 0; index < count; index += 1) {
      at = text.indexOf(words[index]!, at) + words[index]!.length
    }
    return at
  }
  const day = (offset: number): string => iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset))
  const [a = '', b = '', c = ''] = words
  if (/^(today|сегодня)$/i.test(a)) return { date: day(0), length: span(1) }
  if (/^(tomorrow|tmr|завтра)$/i.test(a)) return { date: day(1), length: span(1) }
  if (/^(послезавтра)$/i.test(a)) return { date: day(2), length: span(1) }
  if (/^(in|через)$/i.test(a) && /^\d{1,3}$/.test(b) && /^(day|days|d|день|дня|дней|week|weeks|w|неделю|недели|недель)$/i.test(c)) {
    const weeks = /^(week|weeks|w|неделю|недели|недель)$/i.test(c)
    return { date: day(Number(b) * (weeks ? 7 : 1)), length: span(3) }
  }
  const weekday = WEEKDAYS.find(([pattern]) => pattern.test(a) || (/^(next|в|во)$/i.test(a) && pattern.test(b)))
  if (weekday) {
    const ahead = (weekday[1] - now.getDay() + 7) % 7 || 7
    return { date: day(ahead), length: span(weekday[0].test(a) ? 1 : 2) }
  }
  const exact = /^(\d{4})-(\d{2})-(\d{2})$/.exec(a)
  if (exact) return valid(Number(exact[1]), Number(exact[2]) - 1, Number(exact[3]), span(1))
  const dotted = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{4}))?$/.exec(a)
  if (dotted) return upcoming(Number(dotted[2]) - 1, Number(dotted[1]), dotted[3] ? Number(dotted[3]) : null, now, span(1))
  const monthB = MONTHS.find(([pattern]) => pattern.test(b))
  if (/^\d{1,2}$/.test(a) && monthB) return upcoming(monthB[1], Number(a), null, now, span(2))
  const monthA = MONTHS.find(([pattern]) => pattern.test(a))
  if (monthA && /^\d{1,2}$/.test(b)) return upcoming(monthA[1], Number(b), null, now, span(2))
  return null
}

function valid(year: number, month: number, date: number, length: number): { date: string; length: number } | null {
  const made = new Date(year, month, date)
  return made.getFullYear() === year && made.getMonth() === month && made.getDate() === date ? { date: iso(made), length } : null
}

/** A day and a month with no year mean the next time that day comes. */
function upcoming(month: number, date: number, year: number | null, now: Date, length: number): { date: string; length: number } | null {
  if (year !== null) return valid(year, month, date, length)
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const thisYear = valid(now.getFullYear(), month, date, length)
  if (thisYear && new Date(now.getFullYear(), month, date).getTime() >= today) return thisYear
  return valid(now.getFullYear() + 1, month, date, length)
}

const iso = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/* ---------- the suggestion menu ---------- */

export interface CaptureCommand { id: string; label: string; hint: string; insert: string }

/** What `/` offers. `insert` replaces the typed command; a trailing mark (`#`, `@`) opens the next list at once. */
export const CAPTURE_COMMANDS: readonly CaptureCommand[] = [
  { id: 'personal', label: 'Personal', hint: 'A personal task', insert: '/personal ' },
  { id: 'work', label: 'Work', hint: 'A work task', insert: '/work ' },
  { id: 'project', label: 'Project…', hint: 'Choose the project', insert: '#' },
  { id: 'assign', label: 'Assign…', hint: 'Choose the agent', insert: '@' },
  { id: 'due', label: 'Due…', hint: 'tomorrow, friday, 25 nov', insert: '/due ' },
]

export interface CaptureTrigger { mark: '#' | '@' | '/'; query: string; start: number }

/** The mark being typed right before the caret, if any: `#co` → the project list filtered by "co". */
export function captureTrigger(textBeforeCaret: string): CaptureTrigger | null {
  const match = /(^|\s)([#@/])([^\s#@/]*)$/u.exec(textBeforeCaret)
  if (!match) return null
  return { mark: match[2] as '#' | '@' | '/', query: match[3] ?? '', start: match.index + (match[1] ?? '').length }
}

export interface CaptureOption { id: string; label: string; hint: string; insert: string }

export function captureOptions(trigger: CaptureTrigger, names: CaptureNames): CaptureOption[] {
  const needle = trigger.query.toLocaleLowerCase()
  const fits = (label: string): boolean => needle.length === 0 || label.toLocaleLowerCase().includes(needle)
  const startsFirst = <T extends { label: string }>(list: T[]): T[] => [...list].sort((a, b) => Number(b.label.toLocaleLowerCase().startsWith(needle)) - Number(a.label.toLocaleLowerCase().startsWith(needle)))
  if (trigger.mark === '#') return startsFirst(names.projects.filter((project) => fits(project.name)).map((project) => ({ id: project.id, label: project.name, hint: '', insert: `#${project.name} ` }))).slice(0, 8)
  if (trigger.mark === '@') return startsFirst(names.helpers.filter((helper) => fits(helper.name)).map((helper) => ({ id: helper.id, label: helper.name, hint: '', insert: `@${helper.name} ` }))).slice(0, 8)
  return CAPTURE_COMMANDS.filter((command) => fits(command.label) || command.id.includes(needle)).map((command) => ({ ...command }))
}

function firstLine(text: string): string {
  return text.split('\n')[0]!.trim()
}

/** `inbox/2026-11-07 09-15 Call the bank.md`: the moment, then the first words, safe as a file name. */
export function captureNotePath(text: string, now: Date): string {
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}`
  const words = firstLine(text).replace(/^#+\s*/, '').replace(/[\\/:*?"<>|\u0000-\u001f#[\]]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 6).join(' ')
  const name = words.length > 0 ? `${stamp} ${words.slice(0, 48).trim()}` : stamp
  return `${CAPTURE_FOLDER}/${name}.md`
}

export function captureNoteText(text: string, now: Date): string {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  return `---\ntype: inbox\ndate: ${date}\n---\n\n${text.trim()}\n`
}

/* ---------- the day's list ---------- */

export type TodayReason = 'overdue' | 'due' | 'in_progress' | 'important'

export interface TodayItem {
  task: TaskRecord
  reason: TodayReason
}

/**
 * Overdue first (oldest due date first), then due today, then in progress, then important; a task appears
 * once, under the first reason that fits. Done tasks and tasks still in the inbox are not the day's work.
 */
export function todayTasks(tasks: readonly TaskRecord[], now: Date): TodayItem[] {
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const open = tasks.filter((task) => !isFinished(task.status) && !task.inbox)
  const seen = new Set<string>()
  const take = (list: TaskRecord[], reason: TodayReason): TodayItem[] =>
    list.filter((task) => !seen.has(task.id)).map((task) => {
      seen.add(task.id)
      return { task, reason }
    })
  const byDue = (a: TaskRecord, b: TaskRecord): number => (a.dueDate ?? '').localeCompare(b.dueDate ?? '') || a.priority.localeCompare(b.priority)
  const byPriority = (a: TaskRecord, b: TaskRecord): number => a.priority.localeCompare(b.priority) || a.title.localeCompare(b.title)
  return [
    ...take(open.filter((task) => task.dueDate !== null && task.dueDate < today).sort(byDue), 'overdue'),
    ...take(open.filter((task) => task.dueDate === today).sort(byPriority), 'due'),
    ...take(open.filter((task) => task.status === 'in_progress').sort(byPriority), 'in_progress'),
    ...take(open.filter((task) => task.important).sort(byPriority), 'important'),
  ]
}

export const TODAY_REASON_LABEL: Record<TodayReason, string> = {
  overdue: 'Overdue',
  due: 'Due today',
  in_progress: 'In progress',
  important: 'Important',
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/* ---------- reminders ---------- */

export const MORNING_TIME = '09:00'
export const AFTERNOON_TIME = '15:00'

export interface ReminderSettings {
  morning: boolean
  afternoon: boolean
}

/** Which reminder is due at `now`, given what already fired today (as `YYYY-MM-DD` per kind). */
export function reminderDue(now: Date, settings: ReminderSettings, fired: { morning?: string; afternoon?: string }): 'morning' | 'afternoon' | null {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const clock = `${pad(now.getHours())}:${pad(now.getMinutes())}`
  if (settings.morning && fired.morning !== day && clock >= MORNING_TIME && clock < AFTERNOON_TIME) return 'morning'
  if (settings.afternoon && fired.afternoon !== day && clock >= AFTERNOON_TIME && clock < '20:00') return 'afternoon'
  return null
}
