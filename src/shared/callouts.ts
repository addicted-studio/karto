export type CalloutTone = 'info' | 'warning' | 'ok' | 'danger' | 'quote' | 'note'

const WARNING = new Set(['warning', 'caution', 'attention'])
const OK = new Set(['tip', 'hint', 'success', 'check', 'done', 'example'])
const DANGER = new Set(['danger', 'error', 'bug', 'failure', 'fail'])
const QUOTE = new Set(['quote', 'cite'])
const INFO = new Set(['info', 'note', 'abstract', 'summary', 'todo', 'important', 'question', 'help', 'faq'])

export function calloutTone(kind: string): CalloutTone {
  const name = kind.toLowerCase()
  if (WARNING.has(name)) return 'warning'
  if (OK.has(name)) return 'ok'
  if (DANGER.has(name)) return 'danger'
  if (QUOTE.has(name)) return 'quote'
  if (INFO.has(name)) return 'info'
  return 'note'
}

export function calloutLabel(kind: string): string {
  const trimmed = kind.trim()
  if (trimmed.length === 0) return 'Note'
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}
