import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * macOS APFS is case-insensitive by default, so `Karto` and `flow` cannot sit
 * side by side there. Tests that need both run only where the temp folder can hold them.
 */
export const tmpIsCaseSensitive = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'flow-case-'))
  try {
    mkdirSync(join(probe, 'Probe'))
    return !existsSync(join(probe, 'probe'))
  } finally {
    rmSync(probe, { recursive: true, force: true })
  }
})()
