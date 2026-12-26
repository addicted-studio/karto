import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * An app opened from Finder or the Dock gets launchd's PATH
 * (/usr/bin:/bin:/usr/sbin:/sbin). Codex installed with Homebrew, npm, or nvm
 * is not on it, and the npm `codex` script also needs `node` on PATH.
 *
 * At startup Karto appends the usual install directories that exist (cheap,
 * synchronous), then asks the login shell for its PATH in the background and
 * appends that too. A login shell can take seconds, so the window does not
 * wait for it; starting a run does, up to SHELL_TIMEOUT_MS. Nothing is
 * removed from PATH.
 */

const MARKER = '__FLOW_PATH__'
const SHELL_TIMEOUT_MS = 10_000

export interface InstallDirectoryDeps {
  home: string
  directoryExists: (path: string) => boolean
  listDirectory: (path: string) => string[]
}

export function parseMarkedPath(output: string): string | null {
  const start = output.indexOf(MARKER)
  if (start < 0) return null
  const end = output.indexOf(MARKER, start + MARKER.length)
  if (end < 0) return null
  const value = output.slice(start + MARKER.length, end).trim()
  return value.length > 0 ? value : null
}

export function knownInstallDirectories(deps: InstallDirectoryDeps): string[] {
  const { home } = deps
  const nvmVersions = join(home, '.nvm', 'versions', 'node')
  const nvm = deps.directoryExists(nvmVersions)
    ? deps
        .listDirectory(nvmVersions)
        .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }))
        .map((version) => join(nvmVersions, version, 'bin'))
    : []
  const candidates = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.bun', 'bin'),
    ...nvm,
  ]
  return candidates.filter((directory) => deps.directoryExists(directory))
}

/** Keeps the order of `current`, then appends new entries from each extra list. */
export function mergePath(current: string | undefined, ...extra: Array<string | readonly string[] | null>): string {
  const entries = [current ?? '', ...extra].flatMap((item) => {
    if (!item) return []
    return typeof item === 'string' ? item.split(delimiter) : [...item]
  })
  const seen = new Set<string>()
  const merged: string[] = []
  for (const entry of entries) {
    const trimmed = entry.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    merged.push(trimmed)
  }
  return merged.join(delimiter)
}

export function readLoginShellPath(shell: string, env: NodeJS.ProcessEnv, timeoutMs = SHELL_TIMEOUT_MS): Promise<string | null> {
  return new Promise((resolve) => {
    let stdout = ''
    let settled = false
    const done = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(shell, ['-ilc', `printf '${MARKER}%s${MARKER}' "$PATH"`], {
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done(null)
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.on('error', () => done(null))
    child.on('close', () => done(parseMarkedPath(stdout)))
  })
}

let ready: Promise<void> = Promise.resolve()

/** Packaged macOS builds only. Dev and test runs keep the terminal PATH. */
export function applyShellPath(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  env.PATH = mergePath(
    env.PATH,
    knownInstallDirectories({
      home: homedir(),
      directoryExists: (path) => existsSync(path),
      listDirectory: (path) => {
        try {
          return readdirSync(path)
        } catch {
          return []
        }
      },
    }),
  )
  const shell = env.SHELL?.trim() || '/bin/zsh'
  ready = readLoginShellPath(shell, { ...env }).then((fromShell) => {
    env.PATH = mergePath(env.PATH, fromShell)
  })
  return ready
}

/** Resolves once the login shell PATH is merged, or it timed out. */
export function shellPathReady(): Promise<void> {
  return ready
}
