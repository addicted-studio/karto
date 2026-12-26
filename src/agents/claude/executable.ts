import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/**
 * The Claude CLI the Agent SDK ships for this platform. In a packaged app the package sits inside
 * app.asar, which cannot run a binary, so electron-builder unpacks it and Karto points the SDK there.
 * Returns undefined to let the SDK find its own binary, which is what dev runs and tests do.
 */
export function claudeExecutablePath(): string | undefined {
  const binary = bundledClaudeBinary()
  if (!binary) return undefined
  const unpacked = binary.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
  if (unpacked !== binary && existsSync(unpacked)) return unpacked
  return undefined
}

/** Where the platform package's binary resolves to, packed or not. Null when the package is missing. */
export function bundledClaudeBinary(): string | null {
  try {
    const require = createRequire(import.meta.url)
    const manifest = require.resolve(`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`)
    return join(dirname(manifest), process.platform === 'win32' ? 'claude.exe' : 'claude')
  } catch {
    return null
  }
}
