import { describe, expect, it } from 'vitest'
import { appSupportRoot, vaultDataDirectory, vaultServiceDirectory } from '../src/storage/paths'

describe('storage paths', () => {
  it('keeps the vault service directory and the rebuildable index apart', () => {
    expect(vaultServiceDirectory('/Users/example/Notes')).toBe('/Users/example/Notes/.karto')
    expect(appSupportRoot('darwin', '/Users/example')).toBe('/Users/example/Library/Application Support/Karto')
    expect(vaultDataDirectory('vault-1', 'darwin', '/Users/example')).toBe(
      '/Users/example/Library/Application Support/Karto/vaults/vault-1',
    )
    expect(appSupportRoot('linux', '/home/example')).toBe('/home/example/.local/share/Karto')
  })
})
