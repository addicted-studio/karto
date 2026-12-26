import { createInterface } from 'node:readline'
import { readFileSync, writeFileSync } from 'node:fs'
import { validateClientMessage } from './codex-wire-schema.mjs'

const logPath = process.argv[2]
const methods = []
let waiting = null

const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const message = JSON.parse(trimmed)
  if (message.method === undefined && message.id !== undefined) {
    if (waiting) waiting(message)
    return
  }
  if (typeof message.method === 'string') {
    const validation = validateClientMessage(message)
    methods.push({ method: message.method, params: message.params ?? null, valid: validation.ok, errors: validation.errors })
    if (logPath) writeFileSync(logPath, JSON.stringify(methods))
    if (!validation.ok) {
      if (message.id !== undefined) send({ id: message.id, error: { code: -32602, message: `Invalid request: ${validation.errors}` } })
      return
    }
  }
  const control = readControl()
  if (message.method === 'initialize') {
    send({ id: message.id, result: { userAgent: 'fake', platformFamily: 'test', platformOs: 'test' } })
    return
  }
  if (message.method === 'initialized') return
  if (message.method === 'account/read') {
    send({
      id: message.id,
      result: control.loggedIn
        ? { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true }
        : { account: null, requiresOpenaiAuth: true },
    })
    return
  }
  if (message.method === 'thread/start') {
    if (control.mode === 'start-error') {
      send({ id: message.id, error: { code: 1, message: 'thread/start refused by the fixture' } })
      return
    }
    send({ id: message.id, result: { thread: { id: 'thr_test', sessionId: 'thr_test' } } })
    send({ method: 'thread/started', params: { thread: { id: 'thr_test' } } })
    return
  }
  if (message.method === 'turn/start') {
    const threadId = message.params?.threadId ?? 'thr_test'
    send({ id: message.id, result: { turn: { id: 'turn_test', status: 'inProgress', items: [], error: null } } })
    send({ method: 'turn/started', params: { threadId, turn: { id: 'turn_test', status: 'inProgress', items: [], error: null } } })
    if (control.mode === 'crash') {
      process.exit(1)
    }
    if (control.mode === 'hold' || control.mode === 'interrupt') {
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn_test', itemId: 'msg_1', delta: 'pong' } })
      send({ method: 'turn/plan/updated', params: { threadId, turnId: 'turn_test', plan: [{ step: 'Read the attached note', status: 'inProgress' }] } })
      send({ method: 'item/started', params: { threadId, turnId: 'turn_test', item: { id: 'cmd_1', type: 'commandExecution', command: 'cat notes/brief.md', status: 'inProgress' } } })
      return
    }
    if (control.mode === 'release') {
      send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn_test', itemId: 'msg_1', delta: 'pong' } })
      const timer = setInterval(() => {
        const next = readControl()
        if (next.mode === 'release') return
        clearInterval(timer)
        if (next.mode === 'review' || next.mode === 'subagent') finishReview(threadId, next)
        else send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn_test', status: 'completed', items: [], error: null } } })
      }, 20)
      return
    }
    if (control.mode === 'error') {
      send({ method: 'error', params: { message: 'The model returned an error.', willRetry: false } })
      send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn_test', status: 'failed', items: [], error: { message: 'The model returned an error.' } } } })
      return
    }
    if (control.mode === 'approval') {
      send({
        id: 9001,
        method: 'item/commandExecution/requestApproval',
        params: {
          kind: 'command',
          threadId,
          turnId: 'turn_test',
          itemId: 'cmd_1',
          startedAtMs: Date.now(),
          environmentId: null,
          reason: 'Read the attached note',
          command: 'cat notes/brief.md',
          cwd: '/tmp',
        },
      })
      waiting = (response) => {
        waiting = null
        const decision = response.result?.decision
        if (decision === 'decline' || decision === 'cancel') {
          send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn_test', status: 'interrupted', items: [], error: null } } })
          return
        }
        finishReview(threadId, control)
      }
      return
    }
    if (control.mode === 'question') {
      send({
        id: 9002,
        method: 'item/tool/requestUserInput',
        params: {
          threadId,
          turnId: 'turn_test',
          itemId: 'ask_1',
          questions: [{ id: 'q1', header: 'Tone', question: 'Keep the shorter wording?', isOther: false, isSecret: false, options: [{ label: 'Yes', description: '' }] }],
          isBlocking: true,
          autoResolutionMs: null,
        },
      })
      waiting = () => {
        waiting = null
        send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn_test', itemId: 'msg_1', delta: 'Using the shorter wording.' } })
        finishReview(threadId, control)
      }
      return
    }
    if (control.mode === 'subagent') {
      send({
        method: 'item/started',
        params: {
          threadId,
          turnId: 'turn_test',
          item: {
            type: 'collabAgentToolCall',
            id: 'sub_1',
            tool: 'spawnAgent',
            status: 'inProgress',
            senderThreadId: threadId,
            receiverThreadIds: ['thr_child'],
            prompt: 'Check the wording',
            model: null,
            reasoningEffort: null,
            agentsStates: {},
          },
        },
      })
    }
    send({ method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn_test', itemId: 'msg_1', delta: 'pong' } })
    if (control.mode === 'review' || control.mode === 'subagent') {
      send({
        method: 'turn/plan/updated',
        params: {
          threadId,
          turnId: 'turn_test',
          explanation: null,
          plan: [
            { step: 'Read the note', status: 'completed' },
            { step: 'Prepare the wording', status: 'inProgress' },
          ],
        },
      })
      finishReview(threadId, control)
      return
    }
    send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn_test', status: 'completed', items: [], error: null } } })
    return
  }
  if (message.method === 'turn/interrupt') {
    send({ id: message.id, result: {} })
    send({ method: 'turn/completed', params: { threadId: message.params?.threadId ?? 'thr_test', turn: { id: message.params?.turnId ?? 'turn_test', status: 'interrupted', items: [], error: null } } })
  }
})

function finishReview(threadId, control) {
  const diff = control.diff ?? DEFAULT_DIFF
  send({ method: 'turn/diff/updated', params: { threadId, turnId: 'turn_test', diff } })
  send({ method: 'turn/completed', params: { threadId, turn: { id: 'turn_test', status: 'completed', items: [], error: null } } })
}

function readControl() {
  if (process.env.FAKE_CONTROL) {
    try {
      const parsed = JSON.parse(readFileSync(process.env.FAKE_CONTROL, 'utf8'))
      return {
        loggedIn: parsed.loggedIn !== false,
        mode: typeof parsed.mode === 'string' ? parsed.mode : 'complete',
        diff: typeof parsed.diff === 'string' ? parsed.diff : null,
      }
    } catch {
      return { loggedIn: false, mode: 'complete', diff: null }
    }
  }
  return {
    loggedIn: process.env.FAKE_LOGGED_IN === '1',
    mode: process.env.FAKE_MODE ?? 'complete',
    diff: null,
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

const DEFAULT_DIFF = `--- a/notes/brief.md
+++ b/notes/brief.md
@@ -1,3 +1,3 @@
 # Brief
 
-Status: draft
+Status: ready
`
