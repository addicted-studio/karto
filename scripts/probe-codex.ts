import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codexVersion, redact, resolveCodexCommand, runCodexSession } from '../src/agents/codex/client'
import type { CodexAccountReadResult, CodexProbeResult } from '../src/agents/codex/types'

const interrupt = process.argv.includes('--interrupt')

if (process.env.FLOW_CODEX_FAKE === '1' || process.env.FAKE_LOGGED_IN || process.env.FAKE_MODE) {
  console.error('probe:codex refuses fake Codex settings. Unset FAKE_LOGGED_IN, FAKE_MODE, and FLOW_CODEX_FAKE.')
  process.exit(1)
}

const resolved = resolveCodexCommand()
if (!resolved || resolved.command.includes('fake-app-server')) {
  emit({
    ok: false,
    command: resolved?.command ?? null,
    version: null,
    blocker: {
      code: 'cli_not_found',
      message: 'codex was not found. Install the Codex CLI or set CODEX_BIN to the real binary. Nothing was mocked.',
    },
    events: [],
  })
  process.exit(2)
}

const versionResult = codexVersion(resolved.command)
if (!versionResult.ok) {
  emit({
    ok: false,
    command: resolved.command,
    version: null,
    blocker: { code: 'cli_failed', message: versionResult.message },
    events: [],
  })
  process.exit(2)
}

const command = resolved.command
const source = resolved.source
const cliVersion = versionResult.version

async function main(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), 'flow-codex-probe-'))
  console.log('Karto Codex probe')
  console.log(`command: ${command} (${source})`)
  console.log(`version: ${cliVersion}`)
  console.log(`cwd: ${cwd}`)
  console.log('This sends one real app-server session. It does not invent a login or a result.')

  const result = await runCodexSession({
    command,
    cwd,
    prompt: 'Reply with exactly: pong',
    interrupt,
    timeoutMs: 90_000,
    version: cliVersion,
  })

  printResult(result)
  emit(result)

  if (result.ok && (result.finalStatus === 'completed' || result.finalStatus === 'interrupted') && result.events.length > 0) {
    process.exit(0)
  }
  if (!result.ok && (result.blocker.code === 'not_logged_in' || result.blocker.code === 'cli_not_found' || result.blocker.code === 'cli_failed')) {
    process.exit(2)
  }
  process.exit(1)
}

void main()

function printResult(result: CodexProbeResult): void {
  if (!result.ok && result.account) console.log(`account: ${JSON.stringify(summarizeAccount(result.account))}`)
  if (result.ok) console.log(`account: ${JSON.stringify(summarizeAccount(result.account))}`)
  console.log(`events: ${result.events.length}`)
  for (const event of result.events) {
    console.log(`  ${event.receivedAt} ${event.method}`)
  }
  if (result.ok) {
    console.log(`thread: ${result.threadId}`)
    console.log(`turn: ${result.turnId}`)
    console.log(`final status: ${result.finalStatus}`)
    return
  }
  console.log(`BLOCKER: ${result.blocker.code}`)
  console.log(result.blocker.message)
  if (result.blocker.code === 'rpc_error') {
    console.log('Codex rejected the request. Exit 1 is the probe, not the packaged app.')
  }
  if (result.blocker.code === 'not_logged_in') {
    console.log('No thread was started.')
    console.log('On your Mac, sign in with `npx codex login` (or the Codex app), then run `npm run probe:codex` again.')
  }
}

function summarizeAccount(account: CodexAccountReadResult): Record<string, unknown> {
  if (!account.account) {
    return { account: null, requiresOpenaiAuth: account.requiresOpenaiAuth ?? null }
  }
  return {
    type: account.account.type ?? null,
    emailPresent: Boolean(account.account.email),
    planType: account.account.planType ?? null,
    requiresOpenaiAuth: account.requiresOpenaiAuth ?? null,
  }
}

function emit(result: CodexProbeResult): void {
  const payload = result.ok
    ? {
        ok: true,
        command: result.command,
        version: result.version,
        threadId: result.threadId,
        turnId: result.turnId,
        finalStatus: result.finalStatus,
        events: result.events.map((event) => event.method),
      }
    : {
        ok: false,
        command: result.command,
        version: result.version,
        blocker: { code: result.blocker.code, message: redact(result.blocker.message) },
        events: result.events.map((event) => event.method),
      }
  console.log(`FLOW_CODEX_PROBE ${JSON.stringify(payload)}`)
}
