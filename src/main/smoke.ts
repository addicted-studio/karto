import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import { readFileRevision } from '../domain/revision'
import { writeAtomic } from '../domain/write-service'
import { watchDirectory } from '../storage/watcher'
import type { AgentHostResponse, IndexerResponse } from '../shared/protocol'
import { siblingModule } from './module-path'
import { rebuildVaultIndex } from '../indexer/vault-index'
import { openRunStore, runsDatabasePath } from '../runs/database'
import { shellPathReady } from './shell-path'
import { bundledClaudeBinary, claudeExecutablePath } from '../agents/claude/executable'
import { startMcpServer } from '../mcp/server'

export interface SmokeReport {
  ok: boolean
  platform: NodeJS.Platform
  arch: string
  write: { ok: boolean; detail: string }
  sqlite: { ok: boolean; detail: string; fts5?: boolean; sqliteVersion?: string; hit?: string | null }
  watcher: { ok: boolean; detail: string }
  agentHost: { ok: boolean; detail: string; blockerCode: string | null }
  claude: { ok: boolean; detail: string }
  mcp: { ok: boolean; detail: string }
  runs: { ok: boolean; detail: string }
  failures: string[]
}

export async function runSmoke(): Promise<SmokeReport> {
  const root = mkdtempSync(join(tmpdir(), 'flow-smoke-'))
  const vault = join(root, 'vault')
  const backups = join(root, 'backups')
  const failures: string[] = []
  const report: SmokeReport = {
    ok: false,
    platform: process.platform,
    arch: process.arch,
    write: { ok: false, detail: 'not run' },
    sqlite: { ok: false, detail: 'not run' },
    watcher: { ok: false, detail: 'not run' },
    agentHost: { ok: false, detail: 'not run', blockerCode: null },
    claude: { ok: false, detail: 'not run' },
    mcp: { ok: false, detail: 'not run' },
    runs: { ok: false, detail: 'not run' },
    failures,
  }
  try {
    report.write = checkWrite(vault, backups)
    if (!report.write.ok) failures.push(report.write.detail)
    report.sqlite = await checkSqlite(join(root, 'index.sqlite'))
    if (!report.sqlite.ok) failures.push(report.sqlite.detail)
    report.watcher = await checkWatcher(vault)
    if (!report.watcher.ok) failures.push(report.watcher.detail)
    report.agentHost = await checkAgentHost(root)
    if (!report.agentHost.ok) failures.push(report.agentHost.detail)
    report.claude = await checkClaude()
    if (!report.claude.ok) failures.push(report.claude.detail)
    report.mcp = await checkMcp(root)
    if (!report.mcp.ok) failures.push(report.mcp.detail)
    report.runs = checkRuns(root)
    if (!report.runs.ok) failures.push(report.runs.detail)
    report.ok = failures.length === 0
    return report
  } finally {
    if (report.ok) rmSync(root, { recursive: true, force: true })
  }
}

function checkWrite(vault: string, backups: string): SmokeReport['write'] {
  const target = join(vault, 'smoke.md')
  mkdirSync(vault, { recursive: true })
  const first = Buffer.from('# Smoke\n\nfirst\n', 'utf8')
  const created = writeAtomic({ path: target, contents: first, baseRevision: null, backupsRoot: backups })
  const second = Buffer.from('# Smoke\n\nsecond\n', 'utf8')
  const updated = writeAtomic({ path: target, contents: second, baseRevision: created.revision, backupsRoot: backups })
  const read = readFileRevision(target)
  if (!read || !read.bytes.equals(second)) {
    return { ok: false, detail: 'Read-back did not match the bytes just written.' }
  }
  if (!updated.backupPath) return { ok: false, detail: 'Previous version backup was not created.' }
  const backup = readFileSync(updated.backupPath)
  if (!backup.equals(first)) return { ok: false, detail: 'Backup does not contain the previous bytes.' }
  return { ok: true, detail: 'Wrote a file, kept the previous bytes, and read the new bytes back.' }
}

async function checkSqlite(databasePath: string): Promise<SmokeReport['sqlite']> {
  const child = forkWorker('indexer.js', 'flow-indexer')
  try {
    await waitForReady(child, 'indexer')
    const response = await request<IndexerResponse>(child, {
      id: 'fts-1',
      type: 'fts-smoke',
      databasePath,
      document: { path: 'notes/market.md', body: 'alpha market research notes' },
      query: 'market',
    })
    if (!response.ok) return { ok: false, detail: response.error ?? 'SQLite worker failed.' }
    if (!response.fts5) return { ok: false, detail: 'SQLite was built without FTS5.', fts5: false, sqliteVersion: response.sqliteVersion }
    const hit = response.hits?.[0] ?? null
    if (hit !== 'notes/market.md') {
      return { ok: false, detail: `FTS query did not return the indexed note (got ${hit ?? 'nothing'}).`, fts5: true, sqliteVersion: response.sqliteVersion, hit }
    }
    return { ok: true, detail: 'Utility process opened SQLite, confirmed FTS5, and matched a query.', fts5: true, sqliteVersion: response.sqliteVersion, hit }
  } finally {
    child.kill()
  }
}

function checkRuns(root: string): SmokeReport['runs'] {
  const support = join(root, 'support')
  const vault = join(root, 'runs-vault')
  const vaultId = 'smoke-vault'
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'note.md'), 'alpha market\n')
  const databasePath = runsDatabasePath(support, vaultId)
  const store = openRunStore(databasePath)
  store.insertRun({
    id: 'smoke-run',
    vaultId,
    taskId: 'task',
    helperId: 'helper',
    adapter: 'codex',
    status: 'running',
    threadId: null,
    turnId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    instructions: '',
    contextPaths: [],
    prompt: '',
    summary: '',
    errorCode: null,
    errorMessage: null,
    taskRevision: { mtimeNs: '1', size: 1, sha256: 'abc' },
    taskTitle: 'Smoke',
    taskBody: '',
    diverged: false,
    plan: [],
    scratchPath: null,
  })
  store.close()
  rebuildVaultIndex(join(root, 'index.sqlite'), vault)
  if (!existsSync(databasePath)) return { ok: false, detail: 'Rebuilding the search index deleted runs.sqlite.' }
  const again = openRunStore(databasePath)
  const run = again.getRun('smoke-run')
  again.close()
  if (!run) return { ok: false, detail: 'The main process could not read the run it just stored.' }
  return { ok: true, detail: 'Main process wrote runs.sqlite and a search-index rebuild left it in place.' }
}

async function checkWatcher(vault: string): Promise<SmokeReport['watcher']> {
  const target = join(vault, 'external.txt')
  const seen: string[] = []
  let watcherError: Error | null = null
  const subscription = await watchDirectory(vault, (events) => {
    for (const event of events) seen.push(event.path)
  }, (error) => {
    watcherError = error
  })
  try {
    await delay(200)
    await externalWrite(target, 'changed-from-outside')
    const found = await waitFor(() => seen.some((path) => path.endsWith('external.txt')), 8_000)
    if (watcherError) return { ok: false, detail: `Watcher error: ${watcherError}` }
    if (!found) return { ok: false, detail: 'No watcher event arrived for the external write.' }
    return { ok: true, detail: 'Saw an external file create through @parcel/watcher.' }
  } finally {
    await subscription.unsubscribe()
  }
}

/** The Agent SDK loads in the main process and its CLI binary runs. No API key is needed, and nothing is sent. */
async function checkClaude(): Promise<SmokeReport['claude']> {
  try {
    const sdk = await import('@anthropic-ai/claude-agent-sdk')
    if (typeof sdk.query !== 'function') return { ok: false, detail: 'The Claude Agent SDK loaded without query().' }
  } catch (error) {
    return { ok: false, detail: `The Claude Agent SDK did not load: ${error instanceof Error ? error.message : String(error)}` }
  }
  const binary = claudeExecutablePath() ?? bundledClaudeBinary()
  if (!binary) return { ok: false, detail: 'The Claude CLI binary for this Mac is missing from the app.' }
  const version = await new Promise<{ code: number | null; output: string }>((resolveVersion) => {
    const child = spawn(binary, ['--version'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CONFIG_DIR: tmpdir() } })
    let output = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString('utf8') })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolveVersion({ code: null, output: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveVersion({ code, output })
    })
  })
  if (version.code !== 0) return { ok: false, detail: `The Claude CLI did not run: ${version.output.trim() || `exit ${version.code}`}` }
  return { ok: true, detail: `Claude Agent SDK loaded; CLI ${version.output.trim()} runs from ${binary.includes('app.asar.unpacked') ? 'the unpacked app' : 'node_modules'}.` }
}

/** Karto's MCP server starts inside the packaged app and refuses a request without its token. */
async function checkMcp(root: string): Promise<SmokeReport['mcp']> {
  try {
    const handle = await startMcpServer({ supportDirectory: join(root, 'mcp-support'), vaultRoot: () => null, port: 0 })
    try {
      const response = await fetch(`http://127.0.0.1:${handle.endpoint.port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
      if (response.status !== 401) return { ok: false, detail: `The MCP server answered ${response.status} to a request without a token.` }
      return { ok: true, detail: `MCP server on 127.0.0.1:${handle.endpoint.port} refused a request without the token.` }
    } finally {
      await handle.close()
    }
  } catch (error) {
    return { ok: false, detail: `The MCP server did not start: ${error instanceof Error ? error.message : String(error)}` }
  }
}

const ACCEPTED_BLOCKERS = new Set(['cli_not_found', 'not_logged_in'])

async function checkAgentHost(root: string): Promise<SmokeReport['agentHost']> {
  await shellPathReady()
  const child = forkWorker('agentHost.js', 'flow-agent-host')
  try {
    await waitForReady(child, 'agent host')
    const response = await request<AgentHostResponse>(child, {
      id: 'codex-1',
      type: 'codex-probe',
      cwd: root,
      prompt: 'Reply with exactly: pong',
      timeoutMs: 20_000,
    })
    if (!response.ok) return { ok: false, detail: response.error ?? 'Agent host failed.', blockerCode: response.blockerCode }
    if (response.blockerCode === null && response.eventCount === 0) {
      return { ok: false, detail: 'Agent host reported a Codex success without events.', blockerCode: null }
    }
    if (response.blockerCode) {
      // A machine without Codex, or signed out, is an honest state. A timeout or a protocol error means the host is broken.
      const ok = ACCEPTED_BLOCKERS.has(response.blockerCode)
      return { ok, detail: `${response.blockerCode}: ${response.blockerMessage ?? ''}`.trim(), blockerCode: response.blockerCode }
    }
    return { ok: true, detail: `Codex returned ${response.eventCount} events.`, blockerCode: null }
  } finally {
    child.kill()
  }
}

function forkWorker(fileName: string, serviceName: string): UtilityProcess {
  return utilityProcess.fork(siblingModule(fileName), [], { serviceName, stdio: 'pipe' })
}

function waitForReady(child: UtilityProcess, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} did not become ready.`)), 15_000)
    const onMessage = (message: { type?: string }): void => {
      if (message?.type === 'ready') {
        clearTimeout(timer)
        child.off('message', onMessage)
        resolve()
      }
    }
    child.on('message', onMessage)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`${name} exited before ready (${code ?? 'null'}).`))
    })
  })
}

function request<T>(child: UtilityProcess, message: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = (message as { id: string }).id
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${id}.`)), 30_000)
    const onMessage = (response: { id?: string; type?: string }): void => {
      if (response?.id !== id) return
      clearTimeout(timer)
      child.off('message', onMessage)
      resolve(response as T)
    }
    child.on('message', onMessage)
    child.postMessage(message)
  })
}

function externalWrite(filePath: string, contents: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', 'printf "%s" "$2" > "$1"', 'flow-external-write', filePath, contents], { stdio: 'ignore' })
    child.once('error', reject)
    child.once('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`External writer exited ${code ?? 'null'}.`))
    })
  })
}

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
      setTimeout(tick, 50)
    }
    tick()
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
