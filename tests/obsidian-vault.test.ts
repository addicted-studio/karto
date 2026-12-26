import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findVaultFile } from '../src/domain/canvas-file'
import { inlineText, parseInlines, parseMarkdownView } from '../src/domain/markdown-view'
import { saveNoteImage } from '../src/domain/note-image'
import { attachmentFolder, dayNotePath, newNoteFolder, readVaultHabits } from '../src/domain/obsidian-settings'
import { resolveVaultImage } from '../src/domain/vault-asset'
import { resolveWikiPath, sectionOf } from '../src/domain/wiki-link'
import { streamFile } from '../src/main/stream-file'
import { createVaultController } from '../src/main/vault-controller'
import { embedSize } from '../src/shared/images'

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'karto-obsidian-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function put(path: string, content: unknown): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
}

describe('what the folder says in .obsidian', () => {
  const day = new Date(2026, 11, 5, 9, 7)

  it('works by Karto’s own rules when it says nothing', () => {
    const habits = readVaultHabits(root)
    expect(dayNotePath(habits, day)).toBe('Daily/2026-12-05.md')
    expect(habits.templates.folder).toBe('templates')
    expect(attachmentFolder(habits, 'a/b.md')).toBeNull()
    expect(newNoteFolder(habits, 'a/b.md')).toBe('')
  })

  it('follows the daily note, template, attachment and new note settings', () => {
    put('.obsidian/daily-notes.json', { folder: 'Journal', format: 'YYYY/MM-DD dddd', template: 'T/Day' })
    put('.obsidian/templates.json', { folder: 'T' })
    put('.obsidian/app.json', { attachmentFolderPath: './files', newFileLocation: 'current' })
    const habits = readVaultHabits(root)
    expect(dayNotePath(habits, day)).toBe('Journal/2026/12-05 Saturday.md')
    expect(habits.daily.template).toBe('T/Day.md')
    expect(attachmentFolder(habits, 'a/b.md')).toBe('a/files')
    expect(newNoteFolder(habits, 'a/b.md')).toBe('a')
    expect(saveNoteImage({ vaultRoot: root, notePath: 'a/b.md', name: 'x.png', mime: 'image/png', bytes: new Uint8Array([1]) })).toMatchObject({ ok: true, relativePath: 'a/files/x.png', embed: '![[a/files/x.png]]' })
  })

  it('keeps the day’s notes at the top where Obsidian’s defaults put them, and never leaves the folder', () => {
    put('.obsidian/app.json', { attachmentFolderPath: '/' })
    put('2026-12-04.md', 'yesterday')
    expect(dayNotePath(readVaultHabits(root), day)).toBe('2026-12-05.md')
    expect(attachmentFolder(readVaultHabits(root), 'a/b.md')).toBe('')
    put('.obsidian/daily-notes.json', { folder: '../../outside' })
    expect(dayNotePath(readVaultHabits(root), day)).toBe('2026-12-05.md')
  })
})

describe('links the way Obsidian writes them', () => {
  const note = '# Top\n\nA paragraph\nof two lines ^para\n\n- one\n- two ^two\n  - under two\n\n| a |\n| - |\n\n^table\n\n## Part\n\n### Detail\n\ntext\n'

  it('finds blocks and headings under headings', () => {
    expect(sectionOf(note, '^para')?.text).toBe('A paragraph\nof two lines ^para')
    expect(sectionOf(note, '^two')?.text).toBe('- two ^two\n  - under two')
    expect(sectionOf(note, '^table')?.text).toBe('| a |\n| - |')
    expect(sectionOf(note, '^none')).toBeNull()
    expect(sectionOf(note, 'Part#Detail')?.text).toBe('### Detail\n\ntext')
  })

  it('opens the end of a path, a relative address and a file that is not a note', async () => {
    expect(resolveWikiPath('Work/Plan', 'x.md', ['a/Work/Plan.md', 'b/Plan.md'])).toBe('a/Work/Plan.md')
    put('a/Note.md', 'x')
    put('b/Other.md', 'x')
    put('b/report.pdf', 'x')
    put('b/pic.png', 'x')
    put('c/pic.png', 'x')
    const controller = createVaultController({ settingsDirectory: mkdtempSync(join(tmpdir(), 'karto-support-')), pickDirectory: async () => root })
    await controller.chooseVault()
    await controller.confirmVault('use-chosen')
    const path = async (target: string) => {
      const link = await controller.resolveNoteLink(target, 'a/Note.md', false)
      return [link.status, link.relativePath, link.heading]
    }
    expect(await path('../b/Other.md')).toEqual(['found', 'b/Other.md', null])
    expect(await path('Other#^x1')).toEqual(['found', 'b/Other.md', '^x1'])
    expect(await path('report.pdf')).toEqual(['found', 'b/report.pdf', null])
    expect(await path('Nowhere')).toEqual(['missing', 'Nowhere.md', null])
    await controller.forgetVault()
    expect(findVaultFile(root, 'z/pic.png', 'a/Note.md')).toBeNull()
    expect(resolveVaultImage(root, 'a/Note.md', '../c/pic.png')).toMatchObject({ ok: true, relativePath: 'c/pic.png' })
    expect(resolveVaultImage(root, 'a/Note.md', '../../etc/pic.png')).toMatchObject({ ok: false })
    // Two files of one name: one of them is shown, as in Obsidian.
    expect(resolveVaultImage(root, 'a/Note.md', 'pic.png|300')).toMatchObject({ ok: true })
    expect(embedSize('pic.png|a caption|300x200')).toEqual({ width: 300, height: 200 })
  })
})

describe('Obsidian’s Markdown', () => {
  it('leaves comments out everywhere but in code', () => {
    const view = parseMarkdownView('a %%x%% b\n\n%%\nhidden\n%%\n\n```\n%% kept %%\n```\n')
    expect(view.blocks.map((block) => block.type)).toEqual(['paragraph', 'code'])
    expect(view.blocks[1]).toMatchObject({ text: '%% kept %%' })
  })

  it('reads callouts with a sign, a nested one and a list in them', () => {
    const [block] = parseMarkdownView('> [!tip]- Title\n> text\n> - one\n>   - two\n> > [!warning]\n> > deep').blocks
    if (block?.type !== 'callout') throw new Error('missing callout')
    expect(block).toMatchObject({ kind: 'tip', fold: '-', title: 'Title' })
    expect(block.blocks.map((item) => item.type)).toEqual(['paragraph', 'list', 'callout'])
    expect(block.blocks[1]).toMatchObject({ items: [{ line: 2, blocks: [{ type: 'list', items: [{ line: 3 }] }] }] })
  })

  it('reads footnotes, math, struck text, escaped signs and marks inside marks', () => {
    const view = parseMarkdownView('One[^a] $x_1$ costs $5 and $6 ~~old~~ \\*plain\\* **bold [[Ann]]**\n\n$$\ny\n$$\n\n[^a]: The *note*\n')
    expect(view.footnotes).toMatchObject([{ id: 'a' }])
    expect(view.blocks[1]).toEqual({ type: 'math', text: 'y' })
    const line = view.blocks[0]
    if (line?.type !== 'paragraph') throw new Error('missing paragraph')
    expect(line.inlines.map((inline) => inline.type)).toEqual(['text', 'footnote', 'text', 'math', 'text', 'strike', 'text', 'strong'])
    expect(inlineText(line.inlines)).toBe('One x_1 costs $5 and $6 old *plain* bold Ann')
    expect(parseInlines('[[Ann\\|A]]')).toEqual([{ type: 'wiki', target: 'Ann', label: 'A' }])
  })
})

describe('sound and film', () => {
  it('gives a player the part it asks for', async () => {
    put('a.mp3', '0123456789')
    const file = join(root, 'a.mp3')
    const part = streamFile(file, 'audio/mpeg', 'bytes=2-4')
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 2-4/10', '234'])
    expect(await streamFile(file, 'audio/mpeg', 'bytes=-3').text()).toBe('789')
    expect(await streamFile(file, 'audio/mpeg', null).text()).toBe(readFileSync(file, 'utf8'))
    expect(streamFile(file, 'audio/mpeg', 'bytes=50-').status).toBe(416)
  })
})
