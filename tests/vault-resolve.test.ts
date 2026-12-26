import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVaultController } from '../src/main/vault-controller'
import { readLocalSettings } from '../src/storage/settings'
import { createFlowFolder, planVaultFolder } from '../src/storage/vault-resolve'
import { tmpIsCaseSensitive } from './support/case-sensitivity'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) {
    chmodSync(directory, 0o755)
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('vault folder resolution', () => {
  it('uses a folder named Karto as it is, in any capitalization, and does not nest another one', async () => {
    for (const name of ['Karto', 'flow', 'KARTO', 'fLoW']) {
      const root = temporary()
      const vault = join(root, name)
      mkdirSync(vault)
      writeFileSync(join(vault, 'note.md'), 'hello\n')
      const plan = await planVaultFolder(vault)
      expect(plan).toMatchObject({ kind: 'use', path: vault, reason: 'named-flow' })
      if (plan.kind === 'use') expect(plan.notice).toContain(vault)
      expect(readdirSync(vault)).toEqual(['note.md'])
    }
  })

  it('uses a folder that already has a .karto marker, even when it also has notes', async () => {
    const vault = temporary()
    mkdirSync(join(vault, '.karto'))
    writeFileSync(join(vault, 'note.md'), 'hello\n')
    const directoryMarker = await planVaultFolder(vault)
    expect(directoryMarker).toMatchObject({ kind: 'use', path: vault, reason: 'marker' })

    const fileMarker = temporary()
    writeFileSync(join(fileMarker, '.karto'), 'marker\n')
    expect(await planVaultFolder(fileMarker)).toMatchObject({ kind: 'use', path: fileMarker, reason: 'marker' })
  })

  it('reuses an existing Karto subfolder in any capitalization and does not create a second one', async () => {
    const parent = temporary()
    const existing = join(parent, 'flow')
    mkdirSync(existing)
    writeFileSync(join(existing, 'kept.md'), 'kept\n')
    const before = lstatSync(existing, { bigint: true }).mtimeNs
    const parentBefore = lstatSync(parent, { bigint: true }).mtimeNs
    const plan = await planVaultFolder(parent)
    expect(plan.kind).toBe('prompt')
    if (plan.kind !== 'prompt') return
    expect(plan.prompt.defaultAction).toBe('use-child')
    expect(plan.prompt.actions[0]?.path).toBe(existing)
    expect(plan.prompt.detail).toContain('already there')

    const decided = await confirm(parent, 'use-child')
    expect(decided.error).toBeNull()
    expect(decided.session.path).toBe(existing)
    expect(decided.notice).toContain('already there')
    expect(readdirSync(parent)).toEqual(['flow'])
    expect(lstatSync(existing, { bigint: true }).mtimeNs).toBe(before)
    expect(lstatSync(parent, { bigint: true }).mtimeNs).toBe(parentBefore)
    expect(readFileSync(join(existing, 'kept.md'), 'utf8')).toBe('kept\n')
  })

  it.skipIf(!tmpIsCaseSensitive)('prefers an exact Karto directory when both casings exist', async () => {
    const parent = temporary()
    mkdirSync(join(parent, 'flow'))
    mkdirSync(join(parent, 'Karto'))
    const plan = await planVaultFolder(parent)
    expect(plan.kind).toBe('prompt')
    if (plan.kind !== 'prompt') return
    expect(plan.prompt.actions[0]?.path).toBe(join(parent, 'Karto'))
  })

  it('asks before using a notes folder or an Obsidian vault, and defaults to the folder as it is', async () => {
    const notes = temporary()
    const note = join(notes, 'nested', 'page.md')
    mkdirSync(join(notes, 'nested'), { recursive: true })
    writeFileSync(note, 'page\n')
    const notePlan = await planVaultFolder(notes)
    expect(notePlan.kind).toBe('prompt')
    if (notePlan.kind !== 'prompt') return
    expect(notePlan.prompt.defaultAction).toBe('use-chosen')
    expect(notePlan.prompt.actions.map((action) => action.label)).toEqual(['Use this folder as is', 'Create Karto folder inside'])
    expect(notePlan.prompt.detail).toContain('Markdown notes')
    expect(notePlan.prompt.detail).toContain(notes)
    expect(notePlan.prompt.detail).toContain(join(notes, 'Karto'))
    expect(notePlan.prompt.actions[0]?.primary).toBe(true)

    const obsidian = temporary()
    mkdirSync(join(obsidian, '.obsidian'))
    const obsidianPlan = await planVaultFolder(obsidian)
    expect(obsidianPlan.kind).toBe('prompt')
    if (obsidianPlan.kind !== 'prompt') return
    expect(obsidianPlan.prompt.defaultAction).toBe('use-chosen')
    expect(obsidianPlan.prompt.detail).toContain('.obsidian')

    const both = temporary()
    mkdirSync(join(both, '.obsidian'))
    writeFileSync(join(both, 'today.md'), 'today\n')
    const bothPlan = await planVaultFolder(both)
    expect(bothPlan.kind).toBe('prompt')
    if (bothPlan.kind !== 'prompt') return
    expect(bothPlan.prompt.detail).toContain('Markdown notes')
    expect(bothPlan.prompt.detail).toContain('.obsidian')
  })

  it('creates a Karto folder inside a notes folder only when that option is chosen, and leaves the notes in place', async () => {
    const notes = temporary()
    const note = join(notes, 'page.md')
    writeFileSync(note, 'page\n')
    const before = lstatSync(note, { bigint: true }).mtimeNs
    const decided = await confirm(notes, 'use-child')
    expect(decided.session.path).toBe(join(notes, 'Karto'))
    expect(decided.notice).toContain('Karto created this folder')
    expect(readdirSync(notes).sort()).toEqual(['Karto', 'page.md'])
    expect(readdirSync(join(notes, 'Karto'))).toEqual([])
    expect(lstatSync(note, { bigint: true }).mtimeNs).toBe(before)
    expect(readFileSync(note, 'utf8')).toBe('page\n')
    expect(readdirSync(join(notes, 'Karto'))).not.toContain('.karto')
  })

  it('opens the enclosing Karto vault when the chosen folder is inside one', async () => {
    const root = temporary()
    const vault = join(root, 'Karto')
    const nested = join(vault, 'Notes', 'topic')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'draft.md'), 'draft\n')
    const plan = await planVaultFolder(nested)
    expect(plan).toMatchObject({ kind: 'use', path: vault, reason: 'enclosing' })
    if (plan.kind === 'use') expect(plan.notice).toContain('did not create a nested one')

    const support = temporary()
    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => nested,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt).toBeNull()
    expect(opened.session).toMatchObject({ state: 'ready', path: vault })
    expect(existsSync(join(nested, 'Karto'))).toBe(false)
    expect(readLocalSettings(support).settings.vaultPath).toBe(vault)
  })

  it('opens the enclosing vault when an ancestor has a .karto marker and is not named Karto', async () => {
    const root = temporary()
    const vault = join(root, 'Notes')
    const nested = join(vault, 'Daily')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(vault, '.karto'), 'marker\n')
    writeFileSync(join(nested, 'today.md'), 'today\n')
    expect(await planVaultFolder(nested)).toMatchObject({ kind: 'use', path: vault, reason: 'enclosing' })
    expect(existsSync(join(nested, 'Karto'))).toBe(false)
  })

  it('refuses to create Karto inside a folder that is already named Karto', async () => {
    const vault = join(temporary(), 'Karto')
    mkdirSync(vault)
    const nested = join(vault, 'Karto')
    const result = await createFlowFolder(nested)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('nested')
    expect(existsSync(nested)).toBe(false)
  })

  it('does not save a folder when creating Karto is denied', async () => {
    const parent = temporary()
    chmodSync(parent, 0o555)
    const support = temporary()
    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => parent,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt?.defaultAction).toBe('use-child')
    expect(readdirSync(parent)).toEqual([])
    const decided = await controller.confirmVault('use-child')
    expect(decided.error).toMatch(/Permission was denied/)
    expect(decided.prompt?.defaultAction).toBe('use-child')
    expect(decided.session.state).toBe('none')
    expect(existsSync(join(support, 'settings.json'))).toBe(false)
    expect(await createFlowFolder(join(parent, 'Karto'))).toMatchObject({ ok: false, code: 'denied' })
    chmodSync(parent, 0o755)
  })

  it('does not replace a file named Karto and does not offer that path for a notes folder', async () => {
    const parent = temporary()
    writeFileSync(join(parent, 'Karto'), 'not a folder\n')
    const blocked = await planVaultFolder(parent)
    expect(blocked.kind).toBe('blocked')
    if (blocked.kind === 'blocked') expect(blocked.message).toContain('is a file')

    const notes = temporary()
    writeFileSync(join(notes, 'Karto'), 'not a folder\n')
    writeFileSync(join(notes, 'page.md'), 'page\n')
    const plan = await planVaultFolder(notes)
    expect(plan.kind).toBe('prompt')
    if (plan.kind !== 'prompt') return
    expect(plan.prompt.actions.map((action) => action.id)).toEqual(['use-chosen'])
    const support = temporary()
    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => parent,
    })
    const opened = await controller.chooseVault()
    expect(opened.error).toMatch(/is a file/)
    expect(opened.session.state).toBe('none')
    expect(readFileSync(join(parent, 'Karto'), 'utf8')).toBe('not a folder\n')
  })

  it('does not follow a symbolic link named Karto', async () => {
    const root = temporary()
    const parent = join(root, 'parent')
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(parent)
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(parent, 'Karto'))
    const plan = await planVaultFolder(parent)
    expect(plan.kind).toBe('blocked')
    if (plan.kind === 'blocked') expect(plan.message).toContain('symbolic link')
  })

  it('cancels without saving and describes a plain folder before creating it', async () => {
    const parent = temporary()
    const support = temporary()
    const controller = createVaultController({
      settingsDirectory: support,
      pickDirectory: async () => parent,
    })
    const opened = await controller.chooseVault()
    expect(opened.prompt?.summary).toBe('Karto will create a folder')
    expect(opened.prompt?.detail).toContain(`Karto will create ${join(parent, 'Karto')}`)
    const cancelled = await controller.cancelVaultPrompt()
    expect(cancelled.prompt).toBeNull()
    expect(cancelled.session.state).toBe('none')
    expect(existsSync(join(support, 'settings.json'))).toBe(false)
    expect(readdirSync(parent)).toEqual([])
    expect((await controller.confirmVault('use-child')).error).toMatch(/Choose a folder again/)
  })
})

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'flow-resolve-'))
  directories.push(directory)
  return directory
}

async function confirm(picked: string, action: 'use-chosen' | 'use-child') {
  const controller = createVaultController({
    settingsDirectory: temporary(),
    pickDirectory: async () => picked,
  })
  const opened = await controller.chooseVault()
  expect(opened.prompt).not.toBeNull()
  return controller.confirmVault(action)
}
