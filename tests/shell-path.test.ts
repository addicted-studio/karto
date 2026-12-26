import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { knownInstallDirectories, mergePath, parseMarkedPath, readLoginShellPath } from '../src/main/shell-path'

const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fakeShell(body: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'flow-shell-'))
  directories.push(directory)
  const shell = join(directory, 'shell')
  writeFileSync(shell, `#!/bin/sh\n${body}\n`)
  chmodSync(shell, 0o755)
  return shell
}

describe('shell PATH for a packaged Mac app', () => {
  it('reads the PATH between markers and ignores shell noise around it', () => {
    expect(parseMarkedPath('Last login: today\n__FLOW_PATH__/opt/homebrew/bin:/usr/bin__FLOW_PATH__\n')).toBe('/opt/homebrew/bin:/usr/bin')
    expect(parseMarkedPath('no markers here')).toBeNull()
    expect(parseMarkedPath('__FLOW_PATH____FLOW_PATH__')).toBeNull()
  })

  it('keeps the Finder PATH first and appends new entries without duplicates', () => {
    expect(mergePath(FINDER_PATH, '/opt/homebrew/bin:/usr/bin', ['/Users/me/.local/bin', '/opt/homebrew/bin'])).toBe(
      '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/Users/me/.local/bin',
    )
    expect(mergePath(FINDER_PATH, null)).toBe(FINDER_PATH)
  })

  it('lists install directories that exist, newer nvm versions first', () => {
    const existing = new Set([
      '/opt/homebrew/bin',
      '/Users/me/.nvm/versions/node',
      '/Users/me/.nvm/versions/node/v9.0.0/bin',
      '/Users/me/.nvm/versions/node/v22.1.0/bin',
    ])
    const found = knownInstallDirectories({
      home: '/Users/me',
      directoryExists: (path) => existing.has(path),
      listDirectory: () => ['v9.0.0', 'v22.1.0'],
    })
    expect(found).toEqual(['/opt/homebrew/bin', '/Users/me/.nvm/versions/node/v22.1.0/bin', '/Users/me/.nvm/versions/node/v9.0.0/bin'])
  })

  it('asks a login shell for PATH and gives up on one that hangs', async () => {
    const env = { PATH: FINDER_PATH }
    expect(await readLoginShellPath(fakeShell(`echo noise; printf '__FLOW_PATH__/opt/x/bin__FLOW_PATH__'`), env)).toBe('/opt/x/bin')
    expect(await readLoginShellPath(fakeShell('sleep 5'), env, 200)).toBeNull()
    expect(await readLoginShellPath('/no/such/shell', env)).toBeNull()
  })
})
