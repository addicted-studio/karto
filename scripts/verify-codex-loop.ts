import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHelper, createTask, loadWorkspace } from '../src/domain/workspace'
import { acceptProposal, readRunDetail, resetRunsForTests, startRun } from '../src/agents/run-loop'
import { listRuns } from '../src/agents/run-loop'
import { isOpenRun } from '../src/shared/runs'

/**
 * One real Codex turn on a throwaway vault. This script refuses a fake
 * app-server and never opens the folder saved in Karto settings.
 *
 * Exit 0 prints `ok`. Exit 2 is a missing CLI or a signed-out Codex.
 * Any other failure prints `fail: …` and exits 1.
 */
const BRIEF = '# Brief\n\nStatus: draft\n'
const NOTE = 'notes/brief.md'

let throwaway = ''

function fail(message: string, code = 1): never {
  const where = throwaway ? ` Throwaway folder: ${throwaway}` : ''
  console.log(`fail: ${message}${where}`)
  process.exit(code)
}

function assertThrowaway(vault: string): void {
  const root = realpathSync(vault)
  const temp = realpathSync(tmpdir())
  if (root !== temp && !root.startsWith(`${temp}/`)) fail('The throwaway vault is not inside the temp directory.')
  const home = process.env.HOME ? resolve(process.env.HOME) : ''
  if (home && (root === home || root.startsWith(`${join(home, 'Documents')}/`) || root.startsWith(`${join(home, 'Develop')}/`))) {
    fail('Refusing to use a folder under the home documents or the checkout.')
  }
}

async function main(): Promise<void> {
  if (process.env.FLOW_CODEX_COMMAND || process.env.FLOW_CODEX_ARGS || process.env.FAKE_CONTROL || process.env.FAKE_LOGGED_IN || process.env.FAKE_MODE) {
    fail('Refusing to run against a fake app-server. Unset FLOW_CODEX_COMMAND, FLOW_CODEX_ARGS, FAKE_CONTROL, FAKE_LOGGED_IN, and FAKE_MODE.')
  }
  const root = mkdtempSync(join(tmpdir(), 'flow-codex-loop-'))
  throwaway = root
  const vault = join(root, 'vault')
  const support = join(root, 'support')
  mkdirSync(join(vault, 'notes'), { recursive: true })
  assertThrowaway(vault)
  const deps = { vaultRoot: vault, supportDirectory: support, timeoutMs: Number(process.env.FLOW_VERIFY_TIMEOUT_MS ?? 240_000) }
  writeFileSync(join(vault, NOTE), BRIEF)
  const task = createTask(deps, {
    title: 'Tighten the brief',
    body: 'Change Status from draft to ready in the attached note. Do not edit TASK.md.\n',
    area: 'work',
    projectId: null,
    status: 'backlog',
    priority: 'p2',
    dueDate: null,
    inbox: false,
  })
  if (!task.ok || !task.createdTaskId) fail(task.message ?? 'The throwaway task could not be created.')
  const helper = createHelper(deps, {
    name: 'Codex check',
    role: 'Editor',
    connection: 'codex',
    projectIds: [],
    workingFolder: null,
    instructions: 'Edit notes/brief.md so the status line says ready. Do not edit TASK.md.',
    model: null,
    parallelLimit: 1,
    autoPickup: false,
    grok: null,
  })
  if (!helper.ok || !helper.createdHelperId) fail(helper.message ?? 'The throwaway helper could not be created.')
  const started = await startRun(deps, { taskId: task.createdTaskId, helperId: helper.createdHelperId, contextPaths: [NOTE] })
  if (!started.ok || !started.runId) {
    const code = started.code === 'not_logged_in' || started.code === 'cli_not_found' ? 2 : 1
    fail(started.message ?? 'Codex did not start.', code)
  }
  const run = await waitFor(vault, support, started.runId, deps.timeoutMs)
  if (run.status !== 'succeeded') {
    const code = run.errorCode === 'not_logged_in' || run.errorCode === 'cli_not_found' ? 2 : 1
    fail(run.errorMessage ?? `The run finished as ${run.status}.`, code)
  }
  if (readFileSync(join(vault, NOTE), 'utf8') !== BRIEF) {
    fail('The vault note changed before it was accepted.')
  }
  const proposal = readRunDetail(vault, support, run.id)?.proposals.find((item) => item.path === NOTE && item.applicable && item.status === 'pending')
  if (!proposal) fail('Codex finished without a file change to review. The note was left untouched.')
  const accepted = acceptProposal(deps, proposal.id)
  if (!accepted.ok) fail(accepted.message ?? 'The suggestion could not be accepted.')
  const after = readFileSync(join(vault, NOTE), 'utf8')
  if (after === BRIEF) fail('Accept reported success but the note did not change.')
  const status = loadWorkspace(deps).tasks.find((item) => item.id === task.createdTaskId)?.status
  if (status === 'done') fail('The task was marked done without a person doing that.')
  if (status !== 'review') fail(`The task status is ${status ?? 'missing'} after a successful run.`)
  rmSync(root, { recursive: true, force: true })
  resetRunsForTests()
  console.log('ok')
}

async function waitFor(vault: string, support: string, runId: string, timeoutMs: number) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const run = listRuns(vault, support).find((item) => item.id === runId)
    if (run && !isOpenRun(run.status)) return run
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  fail('The run did not finish before the timeout. Nothing in the throwaway vault was accepted.')
}

main().catch((error: unknown) => {
  resetRunsForTests()
  fail(error instanceof Error ? error.message : 'The Codex check failed.')
})
