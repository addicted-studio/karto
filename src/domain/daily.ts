/**
 * Daily notes: one note per day under `Daily/`, made from `templates/daily.md` when the folder has one.
 * The template's placeholders are the ones Obsidian's daily-notes and templates plugins use.
 */

import { formatMoment } from './base-expr'

export const DAILY_FOLDER = 'Daily'
export const DAILY_TEMPLATE = 'templates/daily.md'

/** `YYYY-MM-DD` in the local time zone. */
export function dayStamp(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function dailyNotePath(date: Date): string {
  return `${DAILY_FOLDER}/${dayStamp(date)}.md`
}

/**
 * Fills a template: `{{date}}`, `{{YYYY-MM-DD}}`, `{{title}}`, `{{time}}`, `{{date:FORMAT}}` for the common
 * formats, and a bare `YYYY-MM-DD` on a frontmatter `date:` line, which is how many daily templates are written.
 */
export function renderDailyTemplate(template: string, date: Date, title = dayStamp(date), formats?: TemplateFormats): string {
  return renderTemplate(template, date, title, formats)
}

/** How `{{date}}` and `{{time}}` read when the template gives no format of its own. */
export interface TemplateFormats {
  dateFormat: string
  timeFormat: string
}

/** Any template from `templates/`: the date placeholders as above, `{{title}}` the note's name. */
export function renderTemplate(template: string, date: Date, title: string, formats: TemplateFormats = { dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' }): string {
  const stamp = dayStamp(date)
  return template
    .replace(/\{\{\s*(?:date|time)\s*:\s*([^}]+)\}\}/gi, (_match, format: string) => formatMoment(date, format.trim()))
    .replace(/\{\{\s*YYYY-MM-DD\s*\}\}/g, stamp)
    .replace(/\{\{\s*date\s*\}\}/gi, () => formatMoment(date, formats.dateFormat))
    .replace(/\{\{\s*title\s*\}\}/gi, () => title)
    .replace(/\{\{\s*time\s*\}\}/gi, () => formatMoment(date, formats.timeFormat))
    .replace(/^(date|created|added|last_contact):(\s*)YYYY-MM-DD\s*$/m, `$1:$2${stamp}`)
}

export const TEMPLATES_FOLDER = 'templates'

/** A template's name as shown: the file name without `.md`. */
export function templateName(fileName: string): string | null {
  if (!/\.md$/i.test(fileName) || fileName.startsWith('.')) return null
  return fileName.slice(0, -3)
}

/** The note when there is no template: a heading with the date. */
export function defaultDailyNote(date: Date): string {
  return `---\ntype: daily\ndate: ${dayStamp(date)}\ntags: [daily]\n---\n\n# ${dayStamp(date)}\n\n`
}
