/**
 * A task's history as a person reads it. Lines are stored short and exact ("status: in_progress → review; text")
 * so they merge and stay stable; this turns them into words ("Moved to Review, edited the description") and
 * names who did it, with the app's old names (Flow, Bloom) read as Karto.
 */
import { STATUS_LABEL, type TaskStatus } from './tasks'

const ARROW = ' → '

/** Who made a change, as the Activity list shows it. */
export function historyWho(who: string): string {
  const trimmed = who.trim()
  if (/^outside (flow|bloom|karto)$/i.test(trimmed)) return 'Outside Karto'
  return trimmed.replace(/\b(Flow|Bloom)\b/g, 'Karto')
}

function statusWord(value: string): string {
  const key = value.trim().replace(/\s+/g, '_').toLowerCase()
  return STATUS_LABEL[key as TaskStatus] ?? value
}

function none(value: string): boolean {
  return value === 'none' || value === 'unknown' || value.length === 0
}

function one(item: string): string {
  const colon = item.indexOf(': ')
  if (colon < 0) {
    if (item === 'created') return 'created'
    if (item === 'text') return 'edited the description'
    if (item === 'title') return 'renamed'
    return item
  }
  const key = item.slice(0, colon)
  const steps = item.slice(colon + 2).split(ARROW).map((part) => part.trim())
  const to = steps[steps.length - 1] ?? ''
  switch (key) {
    case 'status': return `moved to ${statusWord(to)}`
    case 'priority': return `priority ${to.toUpperCase()}`
    case 'area': return `moved to ${to === 'personal' ? 'Personal' : 'Work'}`
    case 'project': return none(to) ? 'taken out of its project' : `moved to project ${to}`
    case 'part of': return none(to) ? 'no longer part of another task' : `made part of ${to}`
    case 'agent': return none(to) ? 'unassigned' : `given to ${to}`
    case 'due': return none(to) ? 'due date removed' : `due ${to}`
    case 'important': return to === 'yes' ? 'marked important' : 'no longer important'
    case 'inbox': return to === 'sorted' ? 'sorted' : 'back to sorting'
    default: return item
  }
}

/** What happened, as one sentence without a full stop. */
export function historyWhat(what: string): string {
  const parts = what.split(';').map((part) => part.trim()).filter((part) => part.length > 0).map(one)
  const text = parts.join(', ')
  return text.length > 0 ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `2026-11-19 09:42` as `19 Nov 09:42`, with the year only when it is not this one. Anything else is left as it is. */
export function historyStamp(stamp: string, now = new Date()): string {
  const found = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/.exec(stamp.trim())
  if (!found) return stamp
  const [, year, month, day, time] = found
  const name = MONTHS[Number(month) - 1]
  if (!name) return stamp
  return `${Number(day)} ${name}${Number(year) === now.getFullYear() ? '' : ` ${year}`} ${time}`
}
