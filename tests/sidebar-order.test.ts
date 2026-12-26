import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVaultController } from '../src/main/vault-controller'
import { readPageOrder } from '../src/domain/page-order'
import { placed } from '../src/shared/place'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

async function open(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'karto-order-'))
  directories.push(root)
  const vault = join(root, 'vault')
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(vault, path)), { recursive: true })
    writeFileSync(join(vault, path), text)
  }
  const controller = createVaultController({ settingsDirectory: join(root, 'support'), pickDirectory: async () => vault })
  const opened = await controller.chooseVault()
  if (opened.prompt) await controller.confirmVault('use-chosen')
  const names = async (folder: string): Promise<string[]> => (await controller.listDirectory(folder)).entries.map((entry) => entry.name)
  const read = (path: string): string => readFileSync(join(vault, path), 'utf8')
  return { vault, controller, names, read }
}

describe('the order of the sidebar', () => {
  it('puts an item above or below another', () => {
    const at = (key: string, target: string, edge: 'top' | 'bottom'): string => placed(['a', 'b', 'c'], (item) => item, key, { target, edge }).join('')
    expect([at('a', 'c', 'bottom'), at('a', 'c', 'top'), at('c', 'a', 'top'), at('a', 'a', 'top'), at('x', 'a', 'top'), at('a', 'x', 'top')]).toEqual(['bca', 'bac', 'cab', 'abc', 'abc', 'abc'])
  })

  it('keeps the order of projects', async () => {
    const { controller } = await open({ 'a.md': '' })
    const ids: Record<string, string> = {}
    for (const name of ['One', 'Two', 'Three']) ids[name] = (await controller.createProject({ name })).createdProjectId!
    const result = await controller.placeProject({ id: ids.Three, target: ids.One, edge: 'top' })
    expect(result.ok).toBe(true)
    expect((await controller.getWorkspace()).workspace!.projects.map((item) => item.name)).toEqual(['Three', 'One', 'Two'])
    expect((await controller.placeProject({ id: 'gone', target: ids.One, edge: 'top' })).ok).toBe(false)
    expect((await controller.placeProject({ id: ids.One, target: ids.Two })).ok).toBe(false)
  })

  it('keeps a folder\'s order outside its notes, through new files and a rename', async () => {
    const { vault, controller, names, read } = await open({ 'Life/a.md': 'A', 'Life/b.md': 'B', 'Life/c.md': 'C', 'Life/Sub/x.md': 'X' })
    expect(await names('Life')).toEqual(['Sub', 'a.md', 'b.md', 'c.md'])
    expect((await controller.placeEntry({ parent: 'Life', name: 'c.md', target: 'Sub', edge: 'top' })).entries.map((entry) => entry.name)).toEqual(['c.md', 'Sub', 'a.md', 'b.md'])
    writeFileSync(join(vault, 'Life', 'aa.md'), '')
    expect(await names('Life')).toEqual(['c.md', 'Sub', 'a.md', 'b.md', 'aa.md'])
    const note = await controller.readNote('Life/c.md')
    expect((await controller.renameNote({ relativePath: 'Life/c.md', nextTitle: 'z', expected: note.revision })).ok).toBe(true)
    expect(await names('Life')).toEqual(['z.md', 'Sub', 'a.md', 'b.md', 'aa.md'])
    expect(['z', 'a', 'b'].map((name) => read(`Life/${name}.md`))).toEqual(['C', 'A', 'B'])
    expect((await controller.placeEntry({ parent: 'Life', name: 'gone.md', target: 'Sub', edge: 'top' })).ok).toBe(false)
    expect((await controller.placeEntry({ parent: '../', name: 'a', target: 'b', edge: 'top' })).ok).toBe(false)
  })

  it('leaves a broken order file alone', async () => {
    const { vault, controller, names, read } = await open({ 'a.md': '', 'b.md': '' })
    mkdirSync(join(vault, '.karto'), { recursive: true })
    writeFileSync(join(vault, '.karto', 'order.json'), '{ nope')
    expect(await names('')).toEqual(['a.md', 'b.md'])
    expect((await controller.placeEntry({ parent: '', name: 'b.md', target: 'a.md', edge: 'top' })).ok).toBe(false)
    expect(read('.karto/order.json')).toBe('{ nope')
  })

  it('keeps the order of pages in the parent, and of a parent with no note beside the folder', async () => {
    const base = 'business/projects/plan'
    const { vault, controller, read } = await open({ [`${base}.md`]: '# Plan\n', [`${base}/A.md`]: 'a', [`${base}/B.md`]: 'b', [`${base}/C/one.md`]: '1', [`${base}/C/two.md`]: '2' })
    const projectId = (await controller.createProject({ name: 'Plan' })).createdProjectId!
    const pages = async () => (await controller.projectsFiles()).pages![projectId]!
    const titles = async (): Promise<string[]> => (await pages()).children.map((page) => page.title)
    expect(await titles()).toEqual(['A', 'B', 'C'])
    expect(await controller.placePage({ projectId, parent: `${base}.md`, page: `${base}/C.md`, target: `${base}/A.md`, edge: 'top' })).toEqual({ ok: true, message: null })
    expect(await titles()).toEqual(['C', 'A', 'B'])
    expect(readPageOrder(read(`${base}.md`))).toEqual(['C', 'A', 'B'])
    expect(read(`${base}.md`).endsWith('# Plan\n')).toBe(true)
    expect((await controller.placePage({ projectId, parent: `${base}/C.md`, page: `${base}/C/two.md`, target: `${base}/C/one.md`, edge: 'top' })).ok).toBe(true)
    expect((await pages()).children[0]!.children.map((page) => page.title)).toEqual(['two', 'one'])
    expect(existsSync(join(vault, `${base}/C.md`))).toBe(false)
    expect((await controller.placePage({ projectId, parent: `${base}.md`, page: `${base}/C/two.md`, target: `${base}/A.md`, edge: 'top' })).ok).toBe(false)
    expect((await controller.renamePage({ relativePath: `${base}/C.md`, nextTitle: 'Cc', expected: null })).ok).toBe(true)
    expect((await pages()).children[0]!.children.map((page) => page.title)).toEqual(['two', 'one'])
  })
})
