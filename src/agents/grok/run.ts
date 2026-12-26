import { runState, type LiveRun } from '../run-state'
import type { RunDeps, RunStartResult } from '../run-types'
import { markInProgress, patch, recordEvent, settle, workspaceOptions, type LaunchWork } from '../run-common'
import { rememberObservation } from '../../domain/workspace'
import { emptyObserved } from '../../shared/helpers'
import { nowIso } from '../../shared/tasks'

/** A Grok Bot routine webhook: the routine's "POST to" address and its key. */
export interface GrokWebhook {
  url: string
  key: string
}

const SEND_TIMEOUT_MS = 20_000
/** Grok Bot does not document a body limit. Karto keeps the request to a size a chat can take. */
const MAX_BODY_BYTES = 256 * 1024
/** Failures where the request never reached the server, so no routine can have started. */
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'])

/**
 * Sends one task to one existing Grok Bot through its routine webhook. Grok Bot answers 200 when it
 * accepted the call and started a run; it does not report progress or send the result anywhere but the
 * bot's chat. So a 200 makes the run `delivered`, not succeeded. The user opens the chat and attaches
 * the result, or closes the run. Nothing is ever sent twice on its own.
 */
export function launchGrok(deps: RunDeps, work: LaunchWork): Promise<RunStartResult> {
  const runId = work.run.id
  const botName = work.helper.grok?.botName ?? work.helper.name
  const finish = (result: RunStartResult): RunStartResult => {
    if (runState.live.get(runId) === live) runState.live.delete(runId)
    deps.onUpdate?.()
    work.onSettled()
    return result
  }
  const fail = (code: string, message: string): RunStartResult => {
    settle(deps, work.vaultId, runId, 'failed', code, message, work.now, false)
    return finish({ ok: false, code, message, runId })
  }
  const live: LiveRun = {
    runId,
    helperId: work.helper.id,
    adapter: 'grok',
    interruptRequested: false,
    interrupt: async () => ({ ok: false, code: 'cannot_stop', message: `${botName} runs in Grok. Karto cannot stop it from here`, runId }),
    answer: () => {
      throw new Error('Grok Bot does not ask Karto questions')
    },
    stop: () => undefined,
  }
  const hook = deps.grokWebhook?.(work.helper.id) ?? null
  if (!hook) return Promise.resolve(fail('no_webhook', `Add the routine webhook for ${botName} on the agent screen. Nothing was sent`))
  const body = JSON.stringify(payload(work, botName))
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) {
    return Promise.resolve(fail('too_large', 'The task and its attached notes are too large to send to a Grok Bot routine. Attach fewer notes. Nothing was sent'))
  }
  runState.live.set(runId, live)
  const abort = new AbortController()
  const limit = Math.min(SEND_TIMEOUT_MS, work.timeoutMs)
  const timer = setTimeout(() => abort.abort(), limit)
  return fetch(hook.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hook.key}` },
    body,
    signal: abort.signal,
    redirect: 'error',
  }).then((response) => {
    clearTimeout(timer)
    void response.body?.cancel()
    if (response.status !== 200) return fail(`webhook_${response.status}`, refusal(response.status, botName))
    const stamp = nowIso(work.now())
    markInProgress(deps, work.run.taskId)
    patch(deps.supportDirectory, work.vaultId, runId, {
      status: 'delivered',
      startedAt: stamp,
      updatedAt: stamp,
      summary: `Sent to ${botName}. Grok Bot confirms only that the run started. The result appears in the bot’s chat`,
      errorCode: null,
      errorMessage: null,
    })
    recordEvent(deps, work.vaultId, runId, `sent:${runId}`, 'grok/sent', { status: response.status }, work.now)
    rememberObservation(workspaceOptions(deps), work.helper.id, { ...emptyObserved(), start: true })
    return finish({ ok: true, code: 'delivered', message: null, runId })
  }, (error: unknown) => {
    clearTimeout(timer)
    const code = errorCode(error)
    if (code && NOT_SENT.has(code)) {
      return fail('send_failed', `Karto could not reach the webhook (${code}). Nothing was sent`)
    }
    // The request may have reached Grok. Saying "failed" could lead to a second paid run, so this stays unknown.
    const message = abort.signal.aborted
      ? `Karto sent the task to ${botName} but got no answer in ${Math.max(1, Math.round(limit / 1000))} seconds. It may have started. Open the bot’s chat to check. Karto will not send it again on its own`
      : `The connection to ${botName} broke while sending. It may have started. Open the bot’s chat to check. Karto will not send it again on its own`
    settle(deps, work.vaultId, runId, 'unknown', 'no_answer', message, work.now, false)
    return finish({ ok: false, code: 'no_answer', message, runId })
  })
}

/** What the routine receives with its instruction. Field names are Karto's; Grok Bot passes the body to the bot as is. */
function payload(work: LaunchWork, botName: string) {
  return {
    source: 'karto',
    run_id: work.run.id,
    task_id: work.run.taskId,
    bot: botName,
    title: work.run.taskTitle,
    body: work.run.taskBody,
    instructions: work.run.instructions,
    attachments: work.files.map((file) => ({ path: file.relativePath, text: file.text })),
    reply: `Do this task, then reply in this chat with the result. Mention run ${work.run.id} so it can be matched in Karto.`,
  }
}

function refusal(status: number, botName: string): string {
  if (status === 401 || status === 403) return `Grok Bot refused the key (HTTP ${status}). Copy the current key from the routine’s Webhook section. Nothing was started`
  if (status === 404) return `Grok Bot did not find that routine (HTTP 404). Check the “POST to” address. Nothing was started`
  if (status === 429) return `Grok Bot is over its routine run limit (HTTP 429). Try again later. Nothing was started`
  return `Grok Bot answered HTTP ${status}, so no run started for ${botName}. Check that the routine is not paused`
}

function errorCode(error: unknown): string | null {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause
  if (cause && typeof cause.code === 'string') return cause.code
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}
