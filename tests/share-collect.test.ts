import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baseNotes } from '../src/domain/base-notes'
import { listIndexNotes, syncVaultIndex } from '../src/indexer/vault-index'
import { inBase, viewRows } from '../src/domain/bases'
import { collectShare, ShareError, type Collected } from '../src/share/collect'

let root = ''
let index = ''
const write = (path: string, text: string | Buffer): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const share = (path: string): Collected => {
  syncVaultIndex(join(index, 'index.db'), root)
  let next = 0
  return collectShare(root, path, baseNotes(root, listIndexNotes(join(index, 'index.db'))), () => (next += 1).toString(16).padStart(32, '0'))
}
const page = (made: Collected, path: string) => made.bundle.pages.find((item) => item.path === path)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'karto-share-'))
  index = mkdtempSync(join(tmpdir(), 'karto-share-index-'))
  write('business/plan.base', `filters:
  and:
    - file.inFolder("business/plan")
    - file.ext == "md"
views:
  - type: kanban
    name: Board
    image: cover
    groupBy: { property: status }
    order: [file.name, status]
  - type: table
    name: Late
    filters: status == "idea"
    order: [file.name]
`)
  write('business/plan/One.md', `---
status: idea
cover: pic.png
replaced_by: "[[business/secret/Salary]]"
next: "[[business/plan/Two]]"
karto: { id: SECRET-ID }
---
# One

Before %%SECRET-COMMENT%% after <!-- SECRET-HTML -->
See [[business/plan/Two]], [[business/secret/Salary]] and [[business/secret/Salary|the pay]].
[inside](Two.md) [outside](../secret/Salary.md) [web](https://example.com) [disk](file:///Users/SECRET-USER/x)
![[pic.png|200]]
![[business/secret/Salary]]
\`[[code]]\`

| a | b |
|---|---|
| [[business/plan/Two]] | x |
`)
  write('business/plan/Two.md', '---\nstatus: done\n---\nSecond')
  write('business/plan/Two/Deep.md', 'Deep text')
  write('business/secret/Salary.md', '---\nstatus: idea\npay: SECRET-PAY\n---\nSECRET-TEXT')
  write('business/plan.md', 'Overview\n\n![[plan.base]]\n\n```base\nfilters: file.inFolder("business")\nviews:\n  - type: table\n    name: All\n    order: [file.name]\n```\n')
  write('attachments/pic.png', Buffer.from('png'))
  write('attachments/unused.png', Buffer.from('SECRET'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(index, { recursive: true, force: true })
})

describe('what a shared link holds', () => {
  it('shares a base with its pages and the pages inside them, and nothing beside', () => {
    const made = share('business/plan.base')
    expect(made.bundle.kind).toBe('base')
    expect(made.bundle.root).toBe('plan.base')
    expect(made.bundle.pages.map((item) => item.path).sort()).toEqual(['plan/One.md', 'plan/Two.md', 'plan/Two/Deep.md'])
    expect(page(made, 'plan/Two.md')?.children).toEqual(['plan/Two/Deep.md'])
    const text = JSON.stringify(made.bundle)
    expect(text).not.toMatch(/SECRET|business|unused/)
    expect(made.files.size).toBe(1)
  })

  it('keeps links inside the share and leaves the words of the others', () => {
    const text = page(share('business/plan.base'), 'plan/One.md')!.text
    expect(text).not.toContain('# One')
    expect(text).toContain('See [[/plan/Two|Two]], Salary and the pay.')
    expect(text).toContain('[inside](/plan/Two) outside [web](https://example.com) disk')
    expect(text).toContain('![[files/pic.png|200]]')
    expect(text).toContain('`[[code]]`')
    expect(text).toContain('| [[/plan/Two\\|Two]] | x |')
  })

  it('works the filters out, view by view', () => {
    const made = share('business/plan.base')
    const base = made.bundle.bases.find((item) => item.path === 'plan.base')!
    const names = base.base.views.map((view) => viewRows(inBase(base.notes, base.base), base.base, view).map((row) => row.name))
    expect(names).toEqual([['Deep', 'One', 'Two'], ['One']])
    const one = base.notes.find((note) => note.name === 'One')!
    expect(one.properties).toMatchObject({ cover: 'files/pic.png', replaced_by: 'Salary', next: '[[/plan/Two|Two]]' })
    expect(one.properties.karto).toBeUndefined()
  })

  it('shares a page with the pages inside it; a base in it shows only those', () => {
    const made = share('business/plan.md')
    expect(made.bundle.root).toBe('plan.md')
    expect(made.bundle.pages.map((item) => item.path).sort()).toEqual(['plan.md', 'plan/One.md', 'plan/Two.md', 'plan/Two/Deep.md'])
    const block = made.bundle.bases.find((item) => item.path === 'block')!
    expect(block.notes.map((note) => note.name).sort()).toEqual(['Deep', 'One', 'Two', 'plan'])
    expect(page(made, 'plan.md')!.text).toContain('```base\nblock\n```')
    expect(page(made, 'plan.md')!.text).toContain('![[/plan.base|plan]]')
    expect(JSON.stringify(made.bundle)).not.toMatch(/SECRET|business/)
  })

  it('shares one page inside without its parent or its neighbours', () => {
    const made = share('business/plan/Two.md')
    expect(made.bundle.pages.map((item) => item.path).sort()).toEqual(['Two.md', 'Two/Deep.md'])
    expect(made.bundle.bases).toEqual([])
  })

  it('refuses a page that is not there and a base over too many pages', () => {
    expect(() => share('business/none.md')).toThrow(ShareError)
    for (let index = 0; index < 501; index += 1) write(`many/${index}.md`, 'x')
    write('all.base', 'views:\n  - type: table\n    name: All\n')
    expect(() => share('all.base')).toThrow(/up to 500/)
  })
})
