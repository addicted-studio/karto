/**
 * A three-way merge of text, through `git merge-file`: edits to different parts of a note made on two devices
 * combine; edits to the same lines do not, and that is left to the person. A task's `updated_at` moves with
 * every edit on either side, so it is settled first — the later one — rather than counted as a clash.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type MergeResult = { ok: true; merged: Buffer } | { ok: false; reason: 'binary' | 'clash' | 'no-git' }

const UPDATED_AT = /^(\s*updated_at:\s*)(.+)$/m

export function mergeText(local: Buffer, base: Buffer, remote: Buffer): MergeResult {
  const texts = [local, base, remote].map(asText)
  if (texts.some((text) => text === null)) return { ok: false, reason: 'binary' }
  let [mine, common, theirs] = texts as [string, string, string]
  const stamps = [mine, common, theirs].map((text) => UPDATED_AT.exec(text)?.[2] ?? null)
  if (stamps.every((stamp) => stamp !== null)) {
    const later = stamps[0]! >= stamps[2]! ? stamps[0]! : stamps[2]!
    const settle = (text: string): string => text.replace(UPDATED_AT, (_line, head: string) => `${head}${later}`)
    mine = settle(mine)
    common = settle(common)
    theirs = settle(theirs)
  }
  const directory = mkdtempSync(join(tmpdir(), 'flow-merge-'))
  try {
    writeFileSync(join(directory, 'local'), mine)
    writeFileSync(join(directory, 'base'), common)
    writeFileSync(join(directory, 'remote'), theirs)
    const run = spawnSync('git', ['merge-file', '-p', 'local', 'base', 'remote'], { cwd: directory, maxBuffer: 16 * 1024 * 1024 })
    if (run.error || run.status === null) return { ok: false, reason: 'no-git' }
    // The exit status is the number of clashes; negative (seen as 255) is a failure.
    if (run.status !== 0) return { ok: false, reason: run.status === 255 ? 'no-git' : 'clash' }
    return { ok: true, merged: run.stdout }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function asText(bytes: Buffer): string | null {
  if (bytes.includes(0)) return null
  const text = bytes.toString('utf8')
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null
}
