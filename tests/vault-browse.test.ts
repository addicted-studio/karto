import { chmodSync, cpSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { sha256 } from '../src/domain/revision'
import { listVaultDirectory, searchVaultNames } from '../src/domain/vault-tree'
import { createVaultController } from '../src/main/vault-controller'
import { tmpIsCaseSensitive } from './support/case-sensitivity'
import { writeVault } from './support/fixture-vault'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    chmodTree(directory)
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('opening and browsing a vault', () => {
  it.skipIf(!tmpIsCaseSensitive)('keeps a stable order when two folders differ only by case', async () => {
    const root = temporary()
    mkdirSync(join(root, 'notes'))
    mkdirSync(join(root, 'Tasks'))
    mkdirSync(join(root, 'Notes'))
    const first = await listVaultDirectory(root, '')
    const second = await listVaultDirectory(root, '')
    expect(first.map((entry) => entry.name)).toEqual(['Notes', 'notes', 'Tasks'])
    expect(second.map((entry) => entry.name)).toEqual(first.map((entry) => entry.name))
  })

  it('reopens the saved folder and does not change the fixture vault', async () => {
    const root = temporary()
    const vault = join(root, 'vault')
    const support = join(root, 'support')
    const outside = join(root, 'outside.md')
    writeVault(vault)
    writeFileSync(outside, 'secret-bytes')
    writeFileSync(join(vault, 'Notes', 'picture.png'), 'not-a-note')
    writeFileSync(join(vault, 'Notes', '(draft).md'), 'Draft note.\n')
    symlinkSync(outside, join(vault, 'Notes', 'escape.md'))
    symlinkSync(join(root), join(vault, 'linked-dir'))
    mkdirSync(join(vault, '.git'))
    writeFileSync(join(vault, '.git', 'config'), 'git\n')
    const before = snapshot(vault)
    const outsideBefore = snapshotFile(outside)

    let picked: string | null = vault
    const first = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => picked,
    })
    expect((await first.getSession()).state).toBe('none')
    const opened = await first.chooseVault()
    expect(opened.session.state).toBe('none')
    expect(opened.prompt?.defaultAction).toBe('use-chosen')
    expect(opened.prompt?.actions[0]?.label).toBe('Use this folder as is')
    const decided = await first.confirmVault('use-chosen')
    expect(decided.session).toMatchObject({ state: 'ready', path: vault, name: 'vault' })
    expect(decided.notice).toContain(vault)
    expect(readdirSync(vault)).not.toContain('Karto')

    const listing = await first.listDirectory('')
    expect(listing.ok).toBe(true)
    expect(listing.entries.map((entry) => entry.name)).toEqual(['Notes', 'Tasks'])
    const notes = await first.listDirectory('Notes')
    expect(notes.entries.map((entry) => entry.name)).toContain('plain.md')
    expect(notes.entries.map((entry) => entry.name)).not.toContain('escape.md')
    expect(listing.entries.map((entry) => entry.name)).not.toContain('linked-dir')

    const plain = await first.readNote('Notes/plain.md')
    expect(plain).toMatchObject({ ok: true, code: 'ok' })
    expect(plain.text).toContain('A plain note.')
    const spaced = await first.readNote('Notes/spaced name/картинка note.md')
    expect(spaced.text).toContain('Unicode path with spaces.')
    const crlf = await first.readNote('Tasks/crlf-task.md')
    expect(crlf.text).toContain('\r\n')
    const picture = await first.readNote('Notes/picture.png')
    expect(picture).toMatchObject({ ok: false, code: 'not_text', text: null })
    const escape = await first.readNote('Notes/escape.md')
    expect(escape.ok).toBe(false)
    expect(escape.text ?? '').not.toContain('secret-bytes')
    expect(await first.readNote('../outside.md')).toMatchObject({ code: 'invalid_path' })
    expect(await first.readNote('Notes/../../outside.md')).toMatchObject({ code: 'invalid_path' })
    expect(await first.readNote('.obsidian/hidden.md')).toMatchObject({ code: 'invalid_path' })
    expect(await first.listDirectory('.git')).toMatchObject({ code: 'invalid_path' })

    const found = await first.searchNames('заметка')
    expect(found.matches.map((match) => match.relativePath)).toContain('Notes/заметка.md')
    const hidden = await first.searchNames('hidden')
    expect(hidden.matches.map((match) => match.relativePath)).not.toContain('.obsidian/hidden.md')
    const draft = await searchVaultNames(vault, '(draft)')
    expect(draft.matches.map((match) => match.relativePath)).toContain('Notes/(draft).md')

    const recent = await first.recentNotes()
    expect(recent.ok).toBe(true)
    expect(recent.notes.map((note) => note.relativePath)).toContain('Notes/plain.md')
    expect(recent.notes.map((note) => note.relativePath)).not.toContain('.obsidian/hidden.md')

    expect(snapshot(vault)).toEqual(before)
    expect(snapshotFile(outside)).toEqual(outsideBefore)
    expect(readdirSync(vault)).not.toContain('.karto')
    expect(readFileSync(join(support, 'settings.json'), 'utf8')).toContain(vault)

    picked = null
    const second = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => {
        throw new Error('The folder dialog should not open when a folder is already saved.')
      },
    })
    expect(await second.getSession()).toMatchObject({ state: 'ready', path: vault })
    expect((await second.listDirectory('Tasks')).entries.some((entry) => entry.name === 'research-market.md')).toBe(true)
    expect(snapshot(vault)).toEqual(before)

    await second.forgetVault()
    const third = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => null,
    })
    expect((await third.getSession()).state).toBe('none')
    expect(await third.listDirectory('')).toMatchObject({ code: 'not_ready' })
    expect(snapshot(vault)).toEqual(before)
  })

  it('does not create a Karto folder until the path is confirmed', async () => {
    const parent = temporary()
    const before = snapshot(parent)
    const support = temporary()
    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => parent,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt?.defaultAction).toBe('use-child')
    expect(opened.prompt?.detail).toContain(join(parent, 'Karto'))
    expect(opened.session.state).toBe('none')
    expect(snapshot(parent)).toEqual(before)
    expect(await controller.listDirectory('')).toMatchObject({ code: 'not_ready' })

    const decided = await controller.confirmVault('use-child')
    expect(decided.error).toBeNull()
    expect(decided.session).toMatchObject({ state: 'ready', path: join(parent, 'Karto'), name: 'Karto' })
    expect(decided.notice).toContain('Karto created this folder')
    expect(readdirSync(parent)).toEqual(['Karto'])
    expect(readdirSync(join(parent, 'Karto'))).toEqual([])
    expect(await controller.listDirectory('')).toMatchObject({ ok: true, entries: [] })
    expect(await controller.recentNotes()).toMatchObject({ ok: true, notes: [] })
  })

  it('reports a missing folder, a file path, and a folder without permission', async () => {
    const root = temporary()
    const support = join(root, 'support')
    const missing = join(root, 'moved-away')
    const file = join(root, 'notes.md')
    const denied = join(root, 'private')
    writeFileSync(file, 'hello\n')
    mkdirSync(denied)
    chmodSync(denied, 0o000)

    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => missing,
    })
    expect((await controller.chooseVault()).session).toMatchObject({ state: 'missing', path: missing })
    expect((await controller.readNote('notes.md')).code).toBe('not_ready')

    writeFileSync(join(support, 'settings.json'), JSON.stringify({ schema: 1, vaultPath: file }), 'utf8')
    expect(await controller.retryVault()).toMatchObject({ state: 'not_directory', path: file })

    writeFileSync(join(support, 'settings.json'), JSON.stringify({ schema: 1, vaultPath: denied }), 'utf8')
    expect(await controller.retryVault()).toMatchObject({ state: 'denied', path: denied })

    writeFileSync(join(support, 'settings.json'), '{', 'utf8')
    expect(await controller.retryVault()).toMatchObject({
      state: 'none',
      settingsReadable: false,
    })
    expect(readFileSync(file, 'utf8')).toBe('hello\n')
  })

  it('does not follow a directory the user cannot read inside an open vault', async () => {
    const vault = temporary()
    writeFileSync(join(vault, 'visible.md'), 'visible\n')
    const locked = join(vault, 'Locked')
    mkdirSync(locked)
    writeFileSync(join(locked, 'secret.md'), 'secret\n')
    chmodSync(locked, 0o000)
    const before = snapshot(vault)
    const controller = createVaultController({
      settingsDirectory: temporary(),
      pickDirectory: async () => vault,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt?.defaultAction).toBe('use-chosen')
    await controller.confirmVault('use-chosen')
    const root = await controller.listDirectory('')
    expect(root.entries.map((entry) => entry.name)).toContain('Locked')
    expect(await controller.listDirectory('Locked')).toMatchObject({ ok: false, code: 'denied' })
    expect(await controller.readNote('Locked/secret.md')).toMatchObject({ ok: false, code: 'denied', text: null })
    expect(snapshot(vault)).toEqual(before)
  })

  it('browses the committed fixture vault without changing bytes or mtimes', async () => {
    // A copy with the committed bytes and mtimes. Opened in place, a checkout folder named `flow`
    // is itself a Karto vault, and Karto would open that instead of the fixture.
    const vault = join(temporary(), 'vault')
    cpSync(join(process.cwd(), 'fixtures', 'vault'), vault, { recursive: true, preserveTimestamps: true })
    const before = snapshot(vault)
    const controller = createVaultController({
      settingsDirectory: temporary(),
      pickDirectory: async () => vault,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt?.defaultAction).toBe('use-chosen')
    expect(snapshot(vault)).toEqual(before)
    await controller.confirmVault('use-chosen')
    expect((await controller.listDirectory('')).entries.map((entry) => entry.name).sort()).toEqual(['Notes', 'Tasks'])
    await controller.listDirectory('Notes')
    await controller.listDirectory('Notes/spaced name')
    expect((await controller.readNote('Notes/plain.md')).text).toContain('A plain note.')
    expect((await controller.readNote('Tasks/research-market.md')).text).toContain('custom_field: "keep me"')
    await controller.searchNames('market')
    await controller.recentNotes()
    expect(snapshot(vault)).toEqual(before)
    expect(readdirSync(vault)).not.toContain('.karto')
  })

  it('reports outside edits in a vault opened through a symlink', async () => {
    // macOS reports watcher paths resolved (/private/var/… for /var/…), so they must be matched against the real folder.
    const root = temporary()
    const real = join(root, 'real')
    const linked = join(root, 'linked')
    const support = join(root, 'support')
    mkdirSync(join(real, 'Notes'), { recursive: true })
    writeFileSync(join(real, 'Notes', 'заметка.md'), 'Before.\n')
    symlinkSync(real, linked)
    const controller = createVaultController({ settingsDirectory: support, pickDirectory: async () => linked })
    await controller.chooseVault()
    expect((await controller.confirmVault('use-chosen')).session.state).toBe('ready')
    const seen: string[] = []
    controller.startWatching((event) => seen.push(...event.relativePaths))
    try {
      await new Promise((resolve) => setTimeout(resolve, 500))
      writeFileSync(join(real, 'Notes', 'заметка.md'), 'After.\n')
      const started = Date.now()
      while (!seen.includes('Notes/заметка.md') && Date.now() - started < 8_000) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(seen).toContain('Notes/заметка.md')
    } finally {
      await controller.forgetVault()
    }
  })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'flow-browse-'))
  directories.push(directory)
  return directory
}

function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      let stat
      try {
        stat = lstatSync(absolute, { bigint: true })
      } catch {
        out[relative(root, absolute)] = 'unreadable'
        continue
      }
      const rel = relative(root, absolute)
      if (stat.isSymbolicLink()) {
        out[rel] = `link:${stat.mtimeNs.toString()}`
        continue
      }
      if (stat.isDirectory()) {
        out[rel] = `dir:${stat.mtimeNs.toString()}:${stat.mode.toString()}`
        try {
          walk(absolute)
        } catch {
          out[rel] = `${out[rel]}:unreadable`
        }
        continue
      }
      const bytes = readFileSync(absolute)
      out[rel] = `file:${stat.mtimeNs.toString()}:${stat.size.toString()}:${stat.mode.toString()}:${sha256(bytes)}`
    }
  }
  walk(root)
  return out
}

function snapshotFile(filePath: string): string {
  const stat = lstatSync(filePath, { bigint: true })
  const bytes = readFileSync(filePath)
  return `file:${stat.mtimeNs.toString()}:${stat.size.toString()}:${sha256(bytes)}`
}

function chmodTree(directory: string): void {
  try {
    chmodSync(directory, 0o755)
  } catch {
    return
  }
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return
  }
  for (const name of names) {
    const absolute = join(directory, name)
    try {
      const stat = lstatSync(absolute)
      if (stat.isSymbolicLink()) continue
      if (stat.isDirectory()) chmodTree(absolute)
      else chmodSync(absolute, 0o644)
    } catch {
      // Best effort so the temp tree can be removed.
    }
  }
}
