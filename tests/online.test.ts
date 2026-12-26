import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { onlineOffered } from '../src/storage/online'
import { writeSyncSettings } from '../src/storage/sync-settings'

describe('what needs a Karto server', () => {
  let directory: string
  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'karto-online-')) })
  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it('is not offered on a new Mac', () => {
    expect(onlineOffered(directory, {})).toBe(false)
  })

  it('is offered when online.json turns it on, and only then', () => {
    writeFileSync(join(directory, 'online.json'), '{"enabled": false}')
    expect(onlineOffered(directory, {})).toBe(false)
    writeFileSync(join(directory, 'online.json'), 'not json')
    expect(onlineOffered(directory, {})).toBe(false)
    writeFileSync(join(directory, 'online.json'), '{"enabled": true}')
    expect(onlineOffered(directory, {})).toBe(true)
  })

  it('stays where sync or the relay is already set up', () => {
    writeSyncSettings(directory, { server: 'https://sync.example.com', vault: 'v', device: 'Mac', root: '/notes' })
    expect(onlineOffered(directory, {})).toBe(true)
    rmSync(join(directory, 'sync.json'))
    writeFileSync(join(directory, 'relay.json'), '{}')
    expect(onlineOffered(directory, {})).toBe(true)
  })
})
