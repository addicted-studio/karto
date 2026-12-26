import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { watchDirectory } from '../src/storage/watcher'

describe('@parcel/watcher', () => {
  it('reports a file created by another process', async () => {
    const root = mkdtempSync(join(tmpdir(), 'flow-watch-'))
    const target = join(root, 'external.txt')
    const seen: string[] = []
    const subscription = await watchDirectory(root, (events) => {
      for (const event of events) seen.push(event.path)
    })
    try {
      await new Promise((resolve) => setTimeout(resolve, 150))
      await new Promise<void>((resolve, reject) => {
        const child = spawn('/bin/sh', ['-c', 'printf "%s" "$2" > "$1"', 'flow-external-write', target, 'outside'], { stdio: 'ignore' })
        child.once('error', reject)
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`writer exited ${code}`))))
      })
      const found = await waitFor(() => seen.some((path) => path.endsWith('external.txt')), 8_000)
      expect(found).toBe(true)
    } finally {
      await subscription.unsubscribe()
    }
  })
})

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const started = Date.now()
  return new Promise((resolve) => {
    const tick = (): void => {
      if (predicate()) {
        resolve(true)
        return
      }
      if (Date.now() - started > timeoutMs) {
        resolve(false)
        return
      }
      setTimeout(tick, 40)
    }
    tick()
  })
}
