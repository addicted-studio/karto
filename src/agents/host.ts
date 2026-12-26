import { codexVersion, resolveCodexCommand, runCodexSession } from './codex/client'
import type { AgentHostRequest, AgentHostResponse } from '../shared/protocol'

interface UtilityParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

const parent = (process as NodeJS.Process & { parentPort?: UtilityParentPort }).parentPort

if (!parent) {
  console.error('Karto agent host must be started as an Electron utility process')
  process.exit(1)
}

const port: UtilityParentPort = parent

port.on('message', (event) => {
  void handle(event.data).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    const response: AgentHostResponse = {
      id: 'unknown',
      ok: false,
      blockerCode: 'protocol',
      blockerMessage: message,
      eventCount: 0,
      error: message,
    }
    port.postMessage(response)
  })
})

port.postMessage({ type: 'ready' })

async function handle(data: unknown): Promise<void> {
  const message = data as AgentHostRequest
  if (!message || message.type !== 'codex-probe') {
    const response: AgentHostResponse = {
      id: message?.id ?? 'unknown',
      ok: false,
      blockerCode: 'protocol',
      blockerMessage: 'Unknown agent host request',
      eventCount: 0,
    }
    port.postMessage(response)
    return
  }

  const resolved = resolveCodexCommand()
  if (!resolved) {
    port.postMessage(blocked(message.id, 'cli_not_found', 'codex was not found on PATH and CODEX_BIN is unset'))
    return
  }
  const version = codexVersion(resolved.command)
  if (!version.ok) {
    port.postMessage(blocked(message.id, 'cli_failed', version.message))
    return
  }
  const result = await runCodexSession({
    command: resolved.command,
    cwd: message.cwd,
    prompt: message.prompt,
    timeoutMs: message.timeoutMs,
    version: version.version,
  })
  if (result.ok && result.events.length === 0) {
    port.postMessage(blocked(message.id, 'protocol', 'Codex returned success without any events. Karto will not treat that as a completed run'))
    return
  }
  port.postMessage({
    id: message.id,
    ok: true,
    blockerCode: result.ok ? null : result.blocker.code,
    blockerMessage: result.ok ? null : result.blocker.message,
    eventCount: result.events.length,
  })
}

function blocked(id: string, code: string, message: string): AgentHostResponse {
  return { id, ok: true, blockerCode: code, blockerMessage: message, eventCount: 0 }
}
