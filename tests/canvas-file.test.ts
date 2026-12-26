import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCanvasFile, ensureProjectMap, findCanvasFile, projectMapPath, readCanvasFile, saveCanvasFile } from '../src/domain/canvas-file'

const roots: string[] = []

function temp(): { vault: string; support: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-canvas-file-'))
  roots.push(root)
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  return { vault, support: join(root, 'support') }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('canvas files', () => {
  it('makes a canvas, saves over the revision it was read at, and refuses a stale save', () => {
    const { vault, support } = temp()
    const made = createCanvasFile(vault, 'boards', 'Ideas')
    expect(made).toMatchObject({ ok: true, code: 'created', relativePath: 'boards/Ideas.canvas' })
    expect(createCanvasFile(vault, 'boards', 'Ideas.canvas').code).toBe('exists')
    expect(createCanvasFile(vault, '', '  ').code).toBe('invalid')
    const read = readCanvasFile(vault, 'boards/Ideas.canvas')
    expect(read.ok && read.revision).toBeTruthy()
    const saved = saveCanvasFile({ vaultRoot: vault, supportDirectory: support, relativePath: 'boards/Ideas.canvas', text: '{"nodes":[],"edges":[],"x":1}\n', expected: read.revision! })
    expect(saved).toMatchObject({ ok: true, code: 'saved' })
    // The first revision is stale now: the file is left as the newer save wrote it.
    const stale = saveCanvasFile({ vaultRoot: vault, supportDirectory: support, relativePath: 'boards/Ideas.canvas', text: '{"nodes":[],"edges":[],"x":2}\n', expected: read.revision! })
    expect(stale).toMatchObject({ ok: false, code: 'conflict' })
    expect(stale.text).toContain('"x":1')
    expect(readFileSync(join(vault, 'boards/Ideas.canvas'), 'utf8')).toContain('"x":1')
    expect(saveCanvasFile({ vaultRoot: vault, supportDirectory: support, relativePath: 'boards/Ideas.canvas', text: '{"nodes":[],"edges":[],"x":1}\n', expected: saved.revision! }).code).toBe('unchanged')
    expect(readCanvasFile(vault, 'boards/Ideas.md').code).toBe('invalid')
    expect(readCanvasFile(vault, 'boards/Gone.canvas').code).toBe('missing')
  })

  it('finds the canvas a note points at: by path, beside the note, then by name', () => {
    const { vault } = temp()
    mkdirSync(join(vault, 'boards', 'deep'), { recursive: true })
    mkdirSync(join(vault, 'notes'), { recursive: true })
    writeFileSync(join(vault, 'boards', 'Map.canvas'), '{}')
    writeFileSync(join(vault, 'boards', 'deep', 'Map.canvas'), '{}')
    writeFileSync(join(vault, 'notes', 'Local.canvas'), '{}')
    expect(findCanvasFile(vault, 'boards/Map.canvas', 'notes/Plan.md')).toBe('boards/Map.canvas')
    expect(findCanvasFile(vault, 'Local.canvas|the plan', 'notes/Plan.md')).toBe('notes/Local.canvas')
    // By name alone, the shallowest file wins; the extension may be left out.
    expect(findCanvasFile(vault, 'Map', 'notes/Plan.md')).toBe('boards/Map.canvas')
    expect(findCanvasFile(vault, 'map.canvas', 'Plan.md')).toBe('boards/Map.canvas')
    expect(findCanvasFile(vault, 'Nope.canvas', 'Plan.md')).toBeNull()
    expect(findCanvasFile(vault, '../Map.canvas', 'Plan.md')).toBeNull()
  })

  it('gives a project its map once, beside its journal', () => {
    const { vault } = temp()
    expect(projectMapPath('Acme: rollout')).toBe('Projects/Acme- rollout/Map.canvas')
    const first = ensureProjectMap(vault, 'Launch')
    expect(first).toMatchObject({ ok: true, code: 'created', relativePath: 'Projects/Launch/Map.canvas' })
    expect(first.text).toContain('# Launch')
    writeFileSync(join(vault, 'Projects/Launch/Map.canvas'), '{"nodes":[],"edges":[],"mine":true}\n')
    const again = ensureProjectMap(vault, 'Launch')
    expect(again.code).toBe('ok')
    expect(again.text).toContain('"mine":true')
    expect(existsSync(join(vault, 'Projects/Launch/Map.canvas'))).toBe(true)
  })
})
