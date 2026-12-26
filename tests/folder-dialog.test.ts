import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { dialogDefaultPath, folderDialogOptions } from '../src/main/folder-dialog'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('folder dialog options', () => {
  it('asks macOS for a New Folder button, a Choose label, and a starting directory', () => {
    const options = folderDialogOptions('/Users/me/Documents')
    expect(options).toEqual({
      title: 'Choose a folder',
      buttonLabel: 'Choose',
      defaultPath: '/Users/me/Documents',
      message: 'Choose a folder for your notes, or create a new folder',
      properties: ['openDirectory', 'createDirectory'],
    })
    expect(options.properties).not.toContain('promptToCreate')
  })

  it('starts in the current vault parent, then Documents, then home', () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-dialog-'))
    directories.push(root)
    const documents = join(root, 'Documents')
    const home = join(root, 'home')
    mkdirSync(documents)
    expect(dialogDefaultPath({
      currentVault: join(root, 'Karto'),
      documentsPath: documents,
      homePath: home,
    })).toBe(root)
    expect(dialogDefaultPath({
      currentVault: join(root, 'missing', 'Karto'),
      documentsPath: documents,
      homePath: home,
    })).toBe(documents)
    expect(dialogDefaultPath({
      currentVault: null,
      documentsPath: null,
      homePath: home,
    })).toBe(home)
  })
})
