import { spawn } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveCodexCommand } from '../src/agents/codex/client'

const resolved = resolveCodexCommand()
if (!resolved) {
  console.error('BLOCKER: codex was not found. Install the Codex CLI or set CODEX_BIN.')
  process.exit(2)
}

const command = resolved.command

function run(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

async function main(): Promise<void> {
  mkdirSync('schemas/codex', { recursive: true })
  mkdirSync('schemas/codex-json', { recursive: true })
  const tsCode = await run(['app-server', 'generate-ts', '--out', 'schemas/codex'])
  if (tsCode !== 0) process.exit(tsCode)
  const scratch = mkdtempSync(join(tmpdir(), 'flow-codex-schema-'))
  try {
    const jsonCode = await run(['app-server', 'generate-json-schema', '--out', scratch])
    if (jsonCode !== 0) process.exit(jsonCode)
    cpSync(join(scratch, 'ClientRequest.json'), 'schemas/codex-json/ClientRequest.json')
    cpSync(join(scratch, 'ClientNotification.json'), 'schemas/codex-json/ClientNotification.json')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  console.log(`Generated schemas/codex and schemas/codex-json with ${command}. Update schemas/codex/PIN.txt if the CLI version changed.`)
}

void main()
