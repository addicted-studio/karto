import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitAvailable, snapshot } from '../src/domain/history'
import { createVaultController } from '../src/main/vault-controller'
import { writeDaisyLibrary } from './support/daisy-fixture'

const directories: string[] = []
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }) })

async function open(files: Record<string, string>, daisy = false) {
  const root = mkdtempSync(join(tmpdir(), 'karto-move-'))
  directories.push(root)
  const vault = join(root, 'vault')
  mkdirSync(vault)
  if (daisy) writeDaisyLibrary(vault)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(vault, path)), { recursive: true })
    writeFileSync(join(vault, path), text)
  }
  const controller = createVaultController({ settingsDirectory: join(root, 'support'), pickDirectory: async () => vault })
  const opened = await controller.chooseVault()
  if (opened.prompt) await controller.confirmVault('use-chosen')
  const move = (item: string, folder: string, more: { page?: boolean; intoPage?: boolean } = {}) => controller.moveItem({ item, folder, page: more.page ?? false, intoPage: more.intoPage ?? false })
  return { vault, controller, move, read: (path: string): string => readFileSync(join(vault, path), 'utf8'), there: (path: string): boolean => existsSync(join(vault, path)) }
}

describe('moving a row into another folder', () => {
  it('moves a note and keeps links in it and to it', async () => {
    const { move, read, there } = await open({
      'life/Books.md': 'See [[Films]], [[life/Films|the films]], [films](Films.md), [top](../Top.md#Part), [web](https://a.b/Films.md)\n![[assets/cover.png]] ![c](assets/my%20pic.png)\n',
      'life/Films.md': '[[Books]] and [books](./Books.md)\n',
      'life/assets/cover.png': 'x', 'life/assets/my pic.png': 'x',
      'Top.md': '[[life/Books]] [[life/Books#Part|b]] [b](life/Books.md "t") [b](<life/Books.md>) [[Nowhere]] | [[Books]]\n',
      'work/Plan.md': '# Plan\n',
      'map.canvas': '{"nodes":[{"id":"1","type":"file","x":0,"y":0,"width":10,"height":10,"file":"life/Books.md"},{"id":"2","type":"text","x":0,"y":0,"width":10,"height":10,"text":"[[life/Books]]"}],"edges":[]}',
    })
    expect(await move('life/Books.md', 'work')).toEqual({ ok: true, moved: [['life/Books.md', 'work/Books.md']], message: null })
    expect(there('life/Books.md')).toBe(false)
    expect(read('work/Books.md')).toBe('See [[Films]], [[life/Films|the films]], [films](../life/Films.md), [top](../Top.md#Part), [web](https://a.b/Films.md)\n![[life/assets/cover.png]] ![c](../life/assets/my%20pic.png)\n')
    expect(read('life/Films.md')).toBe('[[Books]] and [books](../work/Books.md)\n')
    expect(read('Top.md')).toBe('[[work/Books]] [[work/Books#Part|b]] [b](work/Books.md "t") [b](<work/Books.md>) [[Nowhere]] | [[Books]]\n')
    const nodes = JSON.parse(read('map.canvas')).nodes
    expect([nodes[0].file, nodes[1].text]).toEqual(['work/Books.md', '[[work/Books]]'])
  })

  it('moves a folder whole, with its Base, its order, the pockets and the folders that name it', async () => {
    const { vault, controller, move, read, there } = await open({
      'life/Путь/а.md': '[[б]] [б](б.md) [out](../Out.md) ![[assets/p.png]]\n', 'life/Путь/б.md': '', 'life/Путь/assets/p.png': 'x',
      'life/Путь.base': 'filters:\n  and:\n    - file.inFolder("life/Путь")\n    - "file.inFolder(\\"life/Путь\\")"\n    - file.inFolder("life")\n',
      'life/Out.md': '[[life/Путь/а]] [a](%D0%9F%D1%83%D1%82%D1%8C/%D0%B0.md)\n', 'work/w.md': '',
      '.karto/pocket.json': JSON.stringify({ schema: 1, pockets: [{ id: 'pocket', name: 'Pocket', agents: true, items: [{ id: '1', path: 'life/Путь/а.md', added_at: '' }] }] }),
    })
    const id = (await controller.createProject({ name: 'Garden' })).createdProjectId!
    expect((await controller.updateProject({ id, folders: ['life/Путь/а.md'] })).ok).toBe(true)
    await controller.placeEntry({ parent: 'life/Путь', name: 'б.md', target: 'а.md', edge: 'top' })
    const order = async (folder: string) => (await controller.listDirectory(folder)).entries.map((entry) => entry.name)
    const kept = await order('life/Путь')
    expect((await move('life/Путь', 'work')).message).toBeNull()
    expect([there('life/Путь'), there('work/Путь/assets/p.png'), there('work/Путь.base')]).toEqual([false, true, true])
    expect(read('work/Путь/а.md')).toBe('[[б]] [б](б.md) [out](../../life/Out.md) ![[assets/p.png]]\n')
    expect(read('work/Путь.base')).toBe('filters:\n  and:\n    - file.inFolder("work/Путь")\n    - "file.inFolder(\\"work/Путь\\")"\n    - file.inFolder("life")\n')
    expect(read('life/Out.md')).toBe(`[[work/Путь/а]] [a](${encodeURI('../work/Путь/а.md')})\n`)
    expect(await order('work/Путь')).toEqual(kept)
    expect(JSON.parse(readFileSync(join(vault, '.karto/pocket.json'), 'utf8')).pockets[0].items[0].path).toBe('work/Путь/а.md')
    expect((await controller.getWorkspace()).workspace!.projects[0]!.folders).toEqual(['work/Путь/а.md'])
    // And back: links lead where they did.
    expect((await move('work/Путь', 'life')).ok).toBe(true)
    expect(read('life/Out.md')).toBe('[[life/Путь/а]] [a](%D0%9F%D1%83%D1%82%D1%8C/%D0%B0.md)\n')
    expect(read('life/Путь/а.md')).toBe('[[б]] [б](б.md) [out](../../life/Out.md) ![[assets/p.png]]\n')
  })

  it('moves a page with the pages inside to another project', async () => {
    const base = 'business/projects'
    const { controller, move, there } = await open({ [`${base}/alpha.md`]: '', [`${base}/alpha/One.md`]: '', [`${base}/alpha/One/In.md`]: '', [`${base}/beta.md`]: '' })
    const alpha = (await controller.createProject({ name: 'Alpha' })).createdProjectId!
    const beta = (await controller.createProject({ name: 'Beta' })).createdProjectId!
    expect((await move(`${base}/alpha/One.md`, `${base}/beta`, { page: true, intoPage: true })).ok).toBe(true)
    const pages = (await controller.projectsFiles()).pages!
    expect(pages[alpha]!.children).toEqual([])
    expect(pages[beta]!.children.map((page) => [page.title, page.children.map((child) => child.title)])).toEqual([['One', ['In']]])
    expect(there(`${base}/alpha/One`)).toBe(false)
    expect((await move(`${base}/beta/One.md`, `${base}/beta/One/In`, { page: true, intoPage: true })).ok).toBe(false)
  })

  it('refuses what would lose something, and changes nothing', async () => {
    const { controller, move, there } = await open({
      'Tasks/t.md': '', 'AGENTS.md': '', 'life/a.md': 'mine', 'work/a.md': 'theirs', 'life/pic.png': '', 'life/Empty/x.png': '', 'Projects/Alpha/Map.canvas': '', 'life/Alpha/x.md': '', 'life/b.md': '', 'work/b/in.md': '',
    }, true)
    await controller.createProject({ name: 'Alpha' })
    const results = await Promise.all([
      move('Tasks', 'life'), move('AGENTS.md', 'life'), move('life/a.md', 'work'), move('life', 'life/Empty'), move('life/a.md', 'Daisy'), move('Daisy', 'life'), move('Daisy/Sessions', 'life'),
      move('life/pic.png', 'business/projects/alpha', { intoPage: true }), move('life/Empty', 'business/projects/alpha', { intoPage: true }), move('life/Alpha', 'work'), move('Projects/Alpha', 'work'),
      move('gone.md', 'life'), move('../x.md', 'life'), move('life/a.md', '../out'), move('life/a.md', 'life'), move('life/b.md', 'work', { intoPage: true }),
    ])
    expect(results.map((result) => result.ok)).toEqual(results.map(() => false))
    expect(results.every((result) => (result.message ?? '').length > 0)).toBe(true)
    expect(['Tasks/t.md', 'AGENTS.md', 'life/a.md', 'work/a.md', 'Daisy/Sessions', 'life/Alpha/x.md', 'life/b.md'].every(there)).toBe(true)
  })

  it.skipIf(!gitAvailable())('keeps the earlier versions of a note that moved', async () => {
    const { vault, controller, move } = await open({ 'life/a.md': 'One line that stays\nand another\n', 'work/w.md': '' })
    snapshot(vault)
    const first = await controller.readNote('life/a.md')
    await controller.saveNote({ relativePath: 'life/a.md', text: 'One line that stays\nand another\nthree\n', expected: first.revision })
    snapshot(vault)
    expect((await move('life/a.md', 'work')).ok).toBe(true)
    snapshot(vault)
    const { versions } = await controller.listVersions('work/a.md')
    const texts = await Promise.all(versions.map(async (version) => (await controller.readVersion('work/a.md', version.id)).text))
    expect(versions.some((version) => !version.id.startsWith('snap:'))).toBe(true)
    expect(versions.filter((version) => version.id.startsWith('snap:')).length).toBeGreaterThanOrEqual(2)
    expect(texts).toContain('One line that stays\nand another\n')
    expect(texts).not.toContain(null)
  })
})
