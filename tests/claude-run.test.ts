import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CanUseTool, Options, PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { createHelper, loadWorkspace } from '../src/domain/workspace'
import { answerRun, interruptRun, listRuns, readRunDetail, resetRunsForTests, startRun } from '../src/agents/run-loop'
import type { ClaudeQuery } from '../src/agents/claude/types'
import type { RunRecord } from '../src/shared/runs'
import { isOpenRun } from '../src/shared/runs'
import { TASK_ID, writeVault } from './support/fixture-vault'

const roots: string[] = []
const KEY = 'sk-ant-test-not-a-real-key'
const NOTE = 'Notes/plain.md'

interface Paths { vault: string; support: string }

function temp(): Paths {
  const root = mkdtempSync(join(tmpdir(), 'flow-claude-'))
  roots.push(root)
  const vault = join(root, 'vault')
  writeVault(vault)
  return { vault, support: join(root, 'support') }
}

function helper(paths: Paths): string {
  const created = createHelper({ vaultRoot: paths.vault, supportDirectory: paths.support }, {
    name: 'Cleo',
    role: 'Editor',
    connection: 'claude',
    projectIds: [],
    workingFolder: null,
    instructions: 'Keep notes short.',
    model: 'claude-opus-5-5',
    parallelLimit: 1,
    autoPickup: false,
    grok: null,
  })
  if (!created.ok || !created.createdHelperId) throw new Error(created.message ?? 'helper')
  return created.createdHelperId
}

type Step = (options: Options) => Promise<unknown[] | void> | unknown[] | void

/** A stand-in for the SDK's query(): it yields what each step returns, in order, and records the options. */
function scripted(steps: Step[], seen: { options?: Options; prompt?: unknown }): ClaudeQuery {
  return ((params: { prompt: unknown; options?: Options }) => {
    seen.options = params.options
    seen.prompt = params.prompt
    const options = params.options ?? {}
    return (async function* () {
      for (const step of steps) {
        if (options.abortController?.signal.aborted) throw abortError()
        const produced = await step(options)
        for (const message of produced ?? []) yield message
      }
    })()
  }) as ClaudeQuery
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

const init = (apiKeySource = 'ANTHROPIC_API_KEY'): Step => () => [{ type: 'system', subtype: 'init', apiKeySource, session_id: 'sess-1', model: 'claude-opus-5-5', uuid: 'u-init' }]
const say = (id: string, content: unknown[], parent: string | null = null): Step => () => [{ type: 'assistant', uuid: id, parent_tool_use_id: parent, message: { id, content } }]
const result = (subtype = 'success', isError = false): Step => () => [{ type: 'result', subtype, is_error: isError, uuid: 'u-result', session_id: 'sess-1' }]
const ask = (tool: string, input: Record<string, unknown>, into: { result?: PermissionResult }): Step => async (options) => {
  const gate = options.canUseTool as CanUseTool
  into.result = (await gate(tool, input, { signal: options.abortController!.signal, toolUseID: `use-${tool}`, requestId: `req-${tool}` })) ?? undefined
}

function deps(paths: Paths, query: ClaudeQuery, env: NodeJS.ProcessEnv = {}) {
  return { vaultRoot: paths.vault, supportDirectory: paths.support, timeoutMs: 8_000, claudeApiKey: () => KEY, claudeQuery: query, env }
}

async function until(paths: Paths, runId: string, check: (run: RunRecord) => boolean): Promise<RunRecord> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    const run = listRuns(paths.vault, paths.support).find((item) => item.id === runId)
    if (run && check(run)) return run
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`run ${runId} did not reach the expected state`)
}

const finished = (run: RunRecord) => !isOpenRun(run.status)

afterEach(() => {
  resetRunsForTests()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Claude runs through the Agent SDK', () => {
  it('runs in the run folder with only the API key, writes its edit and puts the task in Review', async () => {
    const paths = temp()
    const seen: { options?: Options; prompt?: unknown } = {}
    const before = readFileSync(join(paths.vault, NOTE), 'utf8')
    const query = scripted([
      init(),
      say('a1', [
        { type: 'text', text: 'Shortening the note.' },
        { type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: 'Read the note', status: 'completed' }, { content: 'Shorten it', status: 'in_progress' }] } },
      ]),
      (options) => {
        writeFileSync(join(options.cwd!, NOTE), 'Short.\n')
        return [{ type: 'assistant', uuid: 'a2', parent_tool_use_id: null, message: { id: 'a2', content: [{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: join(options.cwd!, NOTE) } }] } }]
      },
      result(),
    ], seen)
    const started = await startRun(deps(paths, query, { CLAUDE_CODE_OAUTH_TOKEN: 'oauth-from-claude-ai', ANTHROPIC_AUTH_TOKEN: 'bearer' }), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [NOTE] })
    expect(started).toMatchObject({ ok: true, code: 'ok' })
    const run = await until(paths, started.runId!, finished)
    expect(run.status).toBe('succeeded')
    expect(run.adapter).toBe('claude')
    expect(run.threadId).toBe('sess-1')
    expect(run.summary).toContain('Shortening the note.')
    expect(run.plan).toEqual([{ step: 'Read the note', status: 'completed' }, { step: 'Shorten it', status: 'inProgress' }])

    const options = seen.options!
    expect(options.cwd).toContain(join('scratch', run.id))
    expect(options.cwd!.startsWith(paths.vault)).toBe(false)
    expect(options.env?.ANTHROPIC_API_KEY).toBe(KEY)
    expect(options.env?.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(options.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(options.env?.CLAUDE_CONFIG_DIR).toBe(join(paths.support, 'claude'))
    expect(options.settingSources).toEqual([])
    expect(options.permissionMode).toBe('default')
    expect(options.model).toBe('claude-opus-5-5')
    expect(String(seen.prompt)).toContain('Research market opportunities')

    // The note is changed at once, its earlier text kept as a version; the task waits for the user.
    expect(before).not.toBe('Short.\n')
    expect(readFileSync(join(paths.vault, NOTE), 'utf8')).toBe('Short.\n')
    const proposal = readRunDetail(paths.vault, paths.support, run.id)?.proposals.find((item) => item.path === NOTE)
    expect(proposal?.status).toBe('accepted')
    expect(proposal?.reason).toContain('Claude')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).tasks.find((task) => task.id === TASK_ID)?.status).toBe('review')
    const observed = loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers[0]?.observed
    expect(observed).toMatchObject({ start: true, plan: true, resultDelivery: true, resume: false })
  })

  it('stops before any work when the CLI signed in some other way than the API key', async () => {
    const paths = temp()
    const query = scripted([init('none'), say('a1', [{ type: 'text', text: 'should not run' }]), result()], {})
    const started = await startRun(deps(paths, query), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    expect(started.ok).toBe(false)
    expect(started.code).toBe('auth_source')
    const run = await until(paths, started.runId!, finished)
    expect(run.status).toBe('failed')
    expect(run.summary).toBe('')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).tasks.find((task) => task.id === TASK_ID)?.status).toBe('backlog')
  })

  it('asks the user before a command, keeps file tools inside the run folder, and passes answers back', async () => {
    const paths = temp()
    const outside: { result?: PermissionResult } = {}
    const command: { result?: PermissionResult } = {}
    const question: { result?: PermissionResult } = {}
    const query = scripted([
      init(),
      ask('Write', { file_path: join(paths.vault, 'Notes', 'escape.md') }, outside),
      ask('Bash', { command: 'curl https://example.com', description: 'Fetch a page' }, command),
      ask('AskUserQuestion', { questions: [{ question: 'Which tone?', header: 'Tone', multiSelect: false, options: [{ label: 'Plain', description: '' }, { label: 'Warm', description: '' }] }] }, question),
      result(),
    ], {})
    const started = await startRun(deps(paths, query), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    expect(outside.result?.behavior).toBe('deny')

    const waiting = await until(paths, started.runId!, (run) => run.status === 'awaiting_input')
    const approval = readRunDetail(paths.vault, paths.support, waiting.id)?.pending
    expect(approval?.kind).toBe('approval')
    expect(approval?.detail).toContain('curl https://example.com')
    expect((await answerRun(deps(paths, query), { runId: waiting.id, requestId: approval!.requestId, decision: 'decline' })).ok).toBe(true)
    await until(paths, waiting.id, () => command.result !== undefined)
    expect(command.result?.behavior).toBe('deny')

    await until(paths, waiting.id, (run) => run.status === 'awaiting_input' && readRunDetail(paths.vault, paths.support, run.id)?.pending?.kind === 'question')
    const pending = readRunDetail(paths.vault, paths.support, waiting.id)?.pending
    expect(pending?.questions).toEqual([{ id: 'q1', prompt: 'Which tone?', options: ['Plain', 'Warm'] }])
    await answerRun(deps(paths, query), { runId: waiting.id, requestId: pending!.requestId, decision: 'accept', answers: { q1: 'Warm' } })
    const run = await until(paths, waiting.id, finished)
    expect(question.result).toMatchObject({ behavior: 'allow', updatedInput: { answers: { 'Which tone?': 'Warm' } } })
    expect(run.status).toBe('succeeded')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).helpers[0]?.observed?.approvals).toBe(true)
  })

  it('stops on request and does not mark the task done', async () => {
    const paths = temp()
    const query = scripted([
      init(),
      (options) => new Promise((_resolve, reject) => {
        options.abortController!.signal.addEventListener('abort', () => reject(abortError()))
      }),
      result(),
    ], {})
    const started = await startRun(deps(paths, query), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    await until(paths, started.runId!, (run) => run.status === 'running')
    expect((await interruptRun(deps(paths, query), started.runId!)).ok).toBe(true)
    const run = await until(paths, started.runId!, finished)
    expect(run.status).toBe('interrupted')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).tasks.find((task) => task.id === TASK_ID)?.status).not.toBe('done')
  })

  it('shows a nested agent only from its tool call and records its result', async () => {
    const paths = temp()
    const query = scripted([
      init(),
      say('a1', [{ type: 'tool_use', id: 'agent-1', name: 'Agent', input: { subagent_type: 'researcher', description: 'Look up sources' } }]),
      say('a2', [{ type: 'text', text: 'nested text is not the reply' }], 'agent-1'),
      () => [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'agent-1', content: [{ type: 'text', text: 'Found three sources.' }] }] } }],
      say('a3', [{ type: 'text', text: 'Done.' }]),
      result(),
    ], {})
    const started = await startRun(deps(paths, query), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    const run = await until(paths, started.runId!, finished)
    expect(run.summary).toContain('Done.')
    expect(run.summary).not.toContain('nested text')
    const nodes = readRunDetail(paths.vault, paths.support, run.id)?.subagents ?? []
    expect(nodes).toHaveLength(1)
    expect(nodes[0]).toMatchObject({ name: 'researcher', role: 'Look up sources', status: 'completed', result: 'Found three sources.' })
  })

  it('reports a rejected key as a failure, not a finished task', async () => {
    const paths = temp()
    const query = scripted([
      init(),
      () => [{ type: 'assistant', uuid: 'a1', error: 'authentication_failed', parent_tool_use_id: null, message: { id: 'a1', content: [{ type: 'text', text: 'Invalid API key' }] } }],
      result('success', true),
    ], {})
    const started = await startRun(deps(paths, query), { taskId: TASK_ID, helperId: helper(paths), contextPaths: [] })
    const run = await until(paths, started.runId!, finished)
    expect(run.status).toBe('failed')
    expect(run.errorCode).toBe('auth_failed')
    expect(run.errorMessage).toContain('did not accept the API key')
    expect(loadWorkspace({ vaultRoot: paths.vault, supportDirectory: paths.support }).tasks.find((task) => task.id === TASK_ID)?.status).not.toBe('review')
  })
})
