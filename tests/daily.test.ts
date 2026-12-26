import { describe, expect, it } from 'vitest'
import { dailyNotePath, defaultDailyNote, renderDailyTemplate, renderTemplate, templateName } from '../src/domain/daily'

const DAY = new Date(2026, 10, 4, 9, 5)

describe('daily notes', () => {
  it('names the note by the local day under Daily/', () => {
    expect(dailyNotePath(DAY)).toBe('Daily/2026-11-04.md')
  })

  it("fills a daily template and Obsidian's placeholders", () => {
    const template = '---\ntype: daily\ndate: YYYY-MM-DD\ntags: [daily]\n---\n\n# {{YYYY-MM-DD}}\n\n{{date}} {{time}} {{title}} {{date:DD.MM.YYYY}} {{date:dddd}}\n'
    const text = renderDailyTemplate(template, DAY)
    expect(text).toContain('date: 2026-11-04\n')
    expect(text).toContain('# 2026-11-04')
    expect(text).toContain('2026-11-04 09:05 2026-11-04 04.11.2026 Wednesday')
    expect(defaultDailyNote(DAY)).toContain('# 2026-11-04')
  })

  it('fills any template with the name and the date', () => {
    const text = renderTemplate('---\ntype: decision\ndate: YYYY-MM-DD\n---\n\n# {{title}}\n\nOn {{date}}.\n', DAY, 'Public MIT')
    expect(text).toBe('---\ntype: decision\ndate: 2026-11-04\n---\n\n# Public MIT\n\nOn 2026-11-04.\n')
    expect(templateName('decision.md')).toBe('decision')
    expect(templateName('.DS_Store')).toBeNull()
    expect(templateName('notes.txt')).toBeNull()
  })
})
