import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PDF_PART_BYTES, readPdfPart, statPdf } from '../src/domain/pdf-file'
import { isPdfTarget, parsePdfTarget } from '../src/domain/pdf-link'
import { createVaultController } from '../src/main/vault-controller'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'karto-pdf-'))
  directories.push(directory)
  return directory
}

describe('links to a PDF', () => {
  it('read the page and the height', () => {
    expect(parsePdfTarget('a.pdf')).toEqual({ page: null, height: null })
    expect(parsePdfTarget('a.pdf#page=3')).toEqual({ page: 3, height: null })
    expect(parsePdfTarget('a.pdf#page=3&height=400|Name')).toEqual({ page: 3, height: 400 })
    expect(parsePdfTarget('a.pdf#height=400#page=12')).toEqual({ page: 12, height: 400 })
    expect(parsePdfTarget('a.pdf#page=0&height=5')).toEqual({ page: null, height: 160 })
    expect(parsePdfTarget('a.pdf#height=99999')).toEqual({ page: null, height: 2000 })
    expect(parsePdfTarget('a.pdf|page=4')).toEqual({ page: null, height: null })
  })
  it('are told from other links', () => {
    expect(isPdfTarget('Files/Отчёт.PDF#page=2|Отчёт')).toBe(true)
    expect(isPdfTarget('a.pdf.md')).toBe(false)
    expect(isPdfTarget('Note#a.pdf')).toBe(false)
  })
})

describe('reading a PDF in parts', () => {
  it('gives the bytes asked for, never more than a part at once', async () => {
    const root = temporary()
    const bytes = Buffer.alloc(PDF_PART_BYTES + 500, 7)
    bytes.write('%PDF-1.7')
    bytes[PDF_PART_BYTES + 499] = 9
    writeFileSync(join(root, 'a.pdf'), bytes)
    const file = await statPdf(root, 'a.pdf')
    expect(file.size).toBe(bytes.length)
    expect(Buffer.from(await readPdfPart(root, 'a.pdf', 0, 8, file.stamp)).toString()).toBe('%PDF-1.7')
    expect(await readPdfPart(root, 'a.pdf', 0, 9_999_999, file.stamp)).toHaveLength(PDF_PART_BYTES)
    const end = await readPdfPart(root, 'a.pdf', PDF_PART_BYTES, 9_999_999, file.stamp)
    expect([end.length, end[499]]).toEqual([500, 9])
    for (const [from, to] of [[-1, 5], [5, 5], [bytes.length, bytes.length + 1], [0.5, 3], [NaN, 3]] as const) await expect(readPdfPart(root, 'a.pdf', from, to, file.stamp)).rejects.toMatchObject({ problem: 'error' })
  })

  it('does not mix two versions of a file', async () => {
    const root = temporary()
    writeFileSync(join(root, 'a.pdf'), 'one')
    const { stamp } = await statPdf(root, 'a.pdf')
    writeFileSync(join(root, 'a.pdf'), 'another')
    await expect(readPdfPart(root, 'a.pdf', 0, 2, stamp)).rejects.toMatchObject({ problem: 'changed' })
  })

  it('stays in the folder, off symbolic links and on PDFs', async () => {
    const root = temporary()
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'dir.pdf'), { recursive: true })
    writeFileSync(join(root, 'outside.pdf'), 'secret')
    writeFileSync(join(vault, 'a.md'), 'x')
    mkdirSync(join(root, 'elsewhere'))
    writeFileSync(join(root, 'elsewhere', 'b.pdf'), 'secret')
    symlinkSync(join(root, 'outside.pdf'), join(vault, 'link.pdf'))
    symlinkSync(join(root, 'elsewhere'), join(vault, 'linked'))
    await expect(statPdf(vault, '../outside.pdf')).rejects.toThrow()
    await expect(statPdf(vault, join(root, 'outside.pdf'))).rejects.toThrow()
    await expect(statPdf(vault, 'link.pdf')).rejects.toMatchObject({ problem: 'link' })
    await expect(statPdf(vault, 'linked/b.pdf')).rejects.toMatchObject({ problem: 'link' })
    await expect(statPdf(vault, 'a.md')).rejects.toMatchObject({ problem: 'not_pdf' })
    await expect(statPdf(vault, 'dir.pdf')).rejects.toMatchObject({ problem: 'not_pdf' })
    await expect(statPdf(vault, 'none.pdf')).rejects.toMatchObject({ problem: 'missing' })
  })
})

describe('the folder for Go to… and the PDF viewer', () => {
  it('lists notes, canvases, bases and PDFs, says which paths are there and reads a PDF', async () => {
    const root = temporary()
    const vault = join(root, 'vault')
    mkdirSync(join(vault, 'Notes'), { recursive: true })
    mkdirSync(join(vault, '.obsidian'))
    writeFileSync(join(vault, 'Notes', 'one.md'), '---\naliases: [First, Первая]\n---\n')
    for (const name of ['Notes/map.canvas', 'Notes/table.base', 'Notes/book.pdf', 'Notes/photo.png', '.obsidian/y.md']) writeFileSync(join(vault, name), '%PDF-1.4')
    symlinkSync(join(vault, 'Notes', 'one.md'), join(vault, 'Notes', 'linked.md'))
    const controller = createVaultController({ settingsDirectory: join(root, 'support'), pickDirectory: async () => vault })
    expect(await controller.quickItems()).toEqual({ ok: false, files: [] })
    expect(await controller.existingPaths(['Notes'])).toBeNull()
    expect(await controller.pdfInfo('Notes/book.pdf')).toMatchObject({ ok: false, code: 'not_ready' })
    await controller.chooseVault()
    await controller.confirmVault('use-chosen')
    const { ok, files } = await controller.quickItems()
    expect(ok).toBe(true)
    expect(files.map((file) => `${file.kind} ${file.path}`).sort()).toEqual(['base Notes/table.base', 'canvas Notes/map.canvas', 'note Notes/one.md', 'pdf Notes/book.pdf'])
    expect((await controller.existingPaths(['Notes', 'Notes/one.md', 'Notes/two.md', '../support', 5]))!.sort()).toEqual(['Notes', 'Notes/one.md'])
    const info = await controller.pdfInfo('Notes/book.pdf')
    expect(info).toMatchObject({ ok: true, size: 8 })
    expect(Buffer.from((await controller.pdfPart('Notes/book.pdf', 0, 4, info.stamp)).bytes!).toString()).toBe('%PDF')
    expect(await controller.pdfPart('Notes/book.pdf', 0, 4, 'old')).toMatchObject({ ok: false, code: 'changed' })
    expect(await controller.pdfInfo('../x.pdf')).toMatchObject({ ok: false })
    expect(await controller.pdfInfo(3)).toMatchObject({ ok: false, code: 'invalid_path' })
  })
})
