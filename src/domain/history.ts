/**
 * The folder's history: a git repository kept inside `.karto/history.git`, with the folder itself as its work
 * tree. A snapshot commits whatever changed, whoever changed it (Karto, a helper, Daisy, the person in another
 * app), so every file has versions and a deleted one can come back. Audio and video stay out: they are large,
 * Daisy removes its audio on its own, and the words are in the transcripts. A backup folder gets the history
 * pushed to it and the files laid out plainly, so the backup reads without Karto and without git.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const HISTORY_DIR = join('.karto', 'history.git')
export const MIRROR_REPO = 'Karto history.git'
export const MIRROR_FILES = 'Karto'

/** What never goes into the history: media, the history itself, the index, scratch. */
export const EXCLUDES = [
  '.karto/history.git/', '.karto/index*', '.karto/*.sqlite*', '.karto/*.db*', '*.karto-tmp',
  // The link left where Flow kept its folder, and scratch from before the rename.
  '/.flow', '*.flow-tmp',
  '.DS_Store', '.obsidian/workspace*', '.trash/', '.Trash/',
  '*.m4a', '*.caf', '*.wav', '*.mp3', '*.aiff', '*.aac', '*.flac', '*.ogg', '*.opus',
  '*.mov', '*.mp4', '*.m4v', '*.mkv', '*.webm',
  '*.zip', '*.dmg', '*.tar', '*.gz', '*.tgz', '*.7z', '*.rar',
  // Daisy's screen captures and attachments: pictures of what was on screen, large and theirs; the words are in the transcripts.
  '**/Sessions/*/screenshots/', '**/Sessions/*/attachments/', '**/Projects/**/screenshots/', '**/Projects/**/attachments/',
]

export interface GitRun {
  ok: boolean
  status: number | null
  stdout: string
  stderr: string
}

export interface HistoryStatus {
  git: { ok: true; version: string } | { ok: false; message: string }
  exists: boolean
  snapshots: number
  lastAt: number | null
  bytes: number
}

export interface FileVersion {
  id: string
  savedAtMs: number
  bytes: number
  /** The content's git blob id. */
  blob?: string
  /** Where the file was then. */
  path?: string
}

export function historyDir(vaultRoot: string): string {
  return join(vaultRoot, HISTORY_DIR)
}

let gitCache: HistoryStatus['git'] | null = null

export function gitAvailable(): HistoryStatus['git'] {
  if (gitCache) return gitCache
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8', timeout: 20_000, env: gitEnv() })
  if (probe.error || probe.status !== 0) {
    gitCache = { ok: false, message: probe.error ? probe.error.message : (probe.stderr || 'git did not answer').trim() }
  } else {
    gitCache = { ok: true, version: probe.stdout.trim() }
  }
  return gitCache
}

/** Runs git against the folder's history: the repository in .flow, the folder as its work tree. */
export function git(vaultRoot: string, args: readonly string[], options: { input?: Buffer; binary?: boolean; gitDir?: string; workTree?: string | null; env?: Record<string, string> } = {}): GitRun {
  const env = { ...gitEnv(), ...(options.env ?? {}) }
  env.GIT_DIR = options.gitDir ?? historyDir(vaultRoot)
  if (options.workTree !== null) env.GIT_WORK_TREE = options.workTree ?? vaultRoot
  const result = spawnSync('git', [...args], { cwd: vaultRoot, env, input: options.input, maxBuffer: 64 * 1024 * 1024, timeout: 120_000 })
  if (result.error) return { ok: false, status: null, stdout: '', stderr: result.error.message }
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: options.binary ? (result.stdout as Buffer).toString('latin1') : result.stdout.toString('utf8'),
    stderr: result.stderr.toString('utf8'),
  }
}

function gitEnv(): NodeJS.ProcessEnv {
  // The person's own git configuration (signing, hooks templates, editors) stays out of Karto's history.
  return { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
}

/** Makes the history when there is none, and keeps its settings and excludes current. */
export function ensureHistory(vaultRoot: string): { ok: true } | { ok: false; message: string } {
  const available = gitAvailable()
  if (!available.ok) return { ok: false, message: `git is not available: ${available.message}` }
  const dir = historyDir(vaultRoot)
  if (!existsSync(join(dir, 'HEAD'))) {
    mkdirSync(dir, { recursive: true })
    const init = git(vaultRoot, ['init', '-q', '--initial-branch=main'])
    if (!init.ok) return { ok: false, message: trimError(init) }
  }
  for (const [key, value] of [['user.name', 'Karto'], ['user.email', 'flow@local'], ['core.quotepath', 'false'], ['core.autocrlf', 'false'], ['commit.gpgsign', 'false'], ['core.hooksPath', '/dev/null'], ['gc.auto', '0']]) {
    git(vaultRoot, ['config', key!, value!])
  }
  mkdirSync(join(dir, 'info'), { recursive: true })
  const excludeFile = join(dir, 'info', 'exclude')
  const wanted = `${EXCLUDES.join('\n')}\n`
  if (!existsSync(excludeFile) || readFileSync(excludeFile, 'utf8') !== wanted) writeFileSync(excludeFile, wanted)
  return { ok: true }
}

export interface SnapshotResult {
  ok: boolean
  changed: boolean
  id: string | null
  message: string | null
}

/** Commits what changed since the last snapshot; nothing changed means no commit. */
export function snapshot(vaultRoot: string, now = new Date()): SnapshotResult {
  const ready = ensureHistory(vaultRoot)
  if (!ready.ok) return { ok: false, changed: false, id: null, message: ready.message }
  const add = git(vaultRoot, ['add', '-A', '--', '.'])
  if (!add.ok) return { ok: false, changed: false, id: null, message: trimError(add) }
  const staged = git(vaultRoot, ['diff', '--cached', '--quiet'])
  if (staged.status === 0) return { ok: true, changed: false, id: null, message: null }
  const commit = git(vaultRoot, ['commit', '-q', '--no-verify', '-m', now.toISOString()], { env: { GIT_AUTHOR_DATE: now.toISOString(), GIT_COMMITTER_DATE: now.toISOString() } })
  if (!commit.ok) return { ok: false, changed: false, id: null, message: trimError(commit) }
  const head = git(vaultRoot, ['rev-parse', 'HEAD'])
  // Loose objects pile up one snapshot at a time; every fiftieth snapshot packs them.
  const count = git(vaultRoot, ['rev-list', '--count', 'HEAD'])
  if (count.ok && Number(count.stdout.trim()) % 50 === 0) git(vaultRoot, ['gc', '-q', '--prune=now'])
  return { ok: true, changed: true, id: head.ok ? head.stdout.trim() : null, message: null }
}

export function historyStatus(vaultRoot: string): HistoryStatus {
  const available = gitAvailable()
  const exists = existsSync(join(historyDir(vaultRoot), 'HEAD'))
  if (!available.ok || !exists) return { git: available, exists, snapshots: 0, lastAt: null, bytes: 0 }
  const count = git(vaultRoot, ['rev-list', '--count', 'HEAD'])
  const last = git(vaultRoot, ['log', '-1', '--format=%ct'])
  const size = git(vaultRoot, ['count-objects', '-v'])
  let bytes = 0
  for (const line of size.stdout.split('\n')) {
    const match = /^(size|size-pack): (\d+)$/.exec(line.trim())
    if (match) bytes += Number(match[2]) * 1024
  }
  return {
    git: available,
    exists,
    snapshots: count.ok ? Number(count.stdout.trim()) || 0 : 0,
    lastAt: last.ok && last.stdout.trim() ? Number(last.stdout.trim()) * 1000 : null,
    bytes,
  }
}

/** The snapshots in which a file differed from the one before, newest first. */
export function fileVersions(vaultRoot: string, relativePath: string): FileVersion[] {
  if (!existsSync(join(historyDir(vaultRoot), 'HEAD'))) return []
  const log = git(vaultRoot, ['-c', 'core.quotepath=false', 'log', '--follow', '-M90%', '--name-only', '--format=%x1e%H%x1f%ct', '--', relativePath])
  if (!log.ok) return []
  const out: FileVersion[] = []
  for (const record of log.stdout.split('\x1e')) {
    const [head = '', ...named] = record.trim().split('\n')
    const [sha, stamp] = head.trim().split('\x1f')
    if (!sha || !stamp) continue
    // A note that moved or took a new name had another path in older snapshots.
    const then = named.find((name) => name.length > 0 && !name.startsWith('"')) ?? relativePath
    const blob = git(vaultRoot, ['rev-parse', '--verify', '-q', `${sha}:${then}`])
    // A snapshot in which the file was deleted has no blob: it is not a version to restore.
    if (!blob.ok) continue
    const size = git(vaultRoot, ['cat-file', '-s', blob.stdout.trim()])
    out.push({ id: sha, savedAtMs: Number(stamp) * 1000, bytes: Number(size.stdout.trim()) || 0, blob: blob.stdout.trim(), path: then })
  }
  return out
}

export function readFileVersion(vaultRoot: string, id: string, relativePath: string): Buffer | null {
  if (!/^[0-9a-f]{7,40}$/.test(id)) return null
  const env = gitEnv()
  env.GIT_DIR = historyDir(vaultRoot)
  const show = (path: string) => spawnSync('git', ['show', `${id}:${path}`], { cwd: vaultRoot, env, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
  let result = show(relativePath)
  if (!result.error && result.status !== 0) {
    const then = fileVersions(vaultRoot, relativePath).find((version) => version.id.startsWith(id))?.path
    if (then && then !== relativePath) result = show(then)
  }
  if (result.error || result.status !== 0) return null
  return result.stdout as Buffer
}

export interface MirrorResult {
  ok: boolean
  message: string | null
}

/**
 * Pushes the history to `<folder>/Karto history.git` and lays the latest snapshot out as plain files in
 * `<folder>/Karto`, so the backup reads in Finder and restores by copying. The folder may be iCloud Drive, a
 * disk, anything mounted.
 */
export function mirror(vaultRoot: string, folder: string): MirrorResult {
  if (!existsSync(join(historyDir(vaultRoot), 'HEAD'))) return { ok: false, message: 'There is no snapshot to back up yet' }
  let target: ReturnType<typeof statSync>
  try {
    target = statSync(folder)
  } catch {
    return { ok: false, message: 'The backup folder is not there. Is the disk connected?' }
  }
  if (!target.isDirectory()) return { ok: false, message: 'The backup folder is not a folder' }
  const repo = join(folder, MIRROR_REPO)
  if (!existsSync(join(repo, 'HEAD'))) {
    mkdirSync(repo, { recursive: true })
    const init = git(vaultRoot, ['init', '-q', '--bare', '--initial-branch=main', repo], { gitDir: repo, workTree: null })
    if (!init.ok) return { ok: false, message: trimError(init) }
  }
  const push = git(vaultRoot, ['push', '-q', '--force', repo, 'HEAD:refs/heads/main'])
  if (!push.ok) return { ok: false, message: trimError(push) }
  const files = join(folder, MIRROR_FILES)
  mkdirSync(files, { recursive: true })
  const layOut = git(vaultRoot, ['reset', '-q', '--hard', 'main'], { gitDir: repo, workTree: files })
  if (!layOut.ok) return { ok: false, message: trimError(layOut) }
  return { ok: true, message: null }
}

/** When the mirror was last brought up to date, from the mirror itself. */
export function mirrorLastAt(folder: string): number | null {
  const repo = join(folder, MIRROR_REPO)
  if (!existsSync(join(repo, 'HEAD'))) return null
  const last = git(folder, ['log', '-1', '--format=%ct', 'main'], { gitDir: repo, workTree: null })
  return last.ok && last.stdout.trim() ? Number(last.stdout.trim()) * 1000 : null
}

function trimError(run: GitRun): string {
  return (run.stderr || run.stdout || 'git failed').trim().split('\n').slice(-3).join(' ')
}
