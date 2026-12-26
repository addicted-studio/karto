import type { HelperRecord } from '../shared/helpers'
import { connectionLabel } from '../shared/helpers'
import type { ActivityCard, ActivitySnapshot, AttentionItem, RunRecord } from '../shared/runs'
import { activityLabel, activityTone, isOpenRun, planProgress } from '../shared/runs'

const CARD_ORDER: readonly RunRecord['status'][] = ['awaiting_input', 'running', 'starting', 'unknown', 'delivered', 'queued']

export function buildActivity(input: {
  helpers: readonly HelperRecord[]
  runs: readonly RunRecord[]
  taskTitles: ReadonlyMap<string, string>
}): ActivitySnapshot {
  const cards: ActivityCard[] = input.helpers.map((helper) => {
    const mine = input.runs.filter((run) => run.helperId === helper.id)
    const openRuns = mine.filter((run) => isOpenRun(run.status))
    // With several runs, the card shows the one that most needs a glance: a question first, then work, then the rest.
    const open = [...openRuns].sort((left, right) => CARD_ORDER.indexOf(left.status) - CARD_ORDER.indexOf(right.status))[0] ?? null
    const queued = openRuns.filter((run) => run.status === 'queued').length
    const active = openRuns.length - queued
    const latest = mine[0] ?? null
    const shown = open ?? null
    const tone = activityTone(shown?.status ?? null)
    const progress = planProgress(shown?.plan ?? [])
    const taskId = shown?.taskId ?? null
    let detail: string | null = null
    if (!shown && latest && (latest.status === 'failed' || latest.status === 'interrupted' || latest.status === 'cancelled')) {
      detail = latest.errorMessage ?? 'The last run did not finish'
    }
    if (shown?.status === 'delivered') {
      detail = 'Sent to the bot. Its result is in the bot’s chat; attach it on the task'
    }
    if (shown?.status === 'unknown') {
      detail = shown.errorMessage ?? 'Karto does not know if this is still running'
    }
    const counts = [
      active > 1 ? `${active} tasks open` : null,
      queued > 0 ? `${queued} waiting in the queue` : null,
    ].filter((part): part is string => part !== null)
    if (counts.length > 0) {
      const line = counts.join(', ')
      const sentence = `${line.charAt(0).toUpperCase()}${line.slice(1)}.`
      detail = detail ? `${detail} ${sentence}` : sentence
    }
    return {
      helperId: helper.id,
      name: helper.name,
      connection: helper.connection,
      tone,
      label: activityLabel(tone),
      taskId,
      taskTitle: taskId ? input.taskTitles.get(taskId) ?? shown?.taskTitle ?? null : null,
      detail,
      stepText: progress.current,
      stepsDone: progress.done,
      stepsTotal: progress.total,
      indeterminate: tone === 'working' && progress.total === 0,
      unobserved: shown?.status === 'delivered',
    }
  })
  const helperName = (run: RunRecord): string => input.helpers.find((helper) => helper.id === run.helperId)?.name ?? connectionLabel('codex')
  const taskTitle = (run: RunRecord): string => input.taskTitles.get(run.taskId) ?? run.taskTitle
  const attention: AttentionItem[] = []
  for (const run of input.runs) {
    if (run.status === 'unknown') {
      attention.push({
        runId: run.id,
        taskId: run.taskId,
        helperId: run.helperId,
        kind: run.errorCode === 'stopped_waiting' ? 'stopped_waiting' : 'unknown',
        message: run.errorMessage ?? 'Karto does not know if this run is still going. It was not started again',
        helperName: helperName(run),
        taskTitle: taskTitle(run),
      })
    }
  }
  const waiting = input.runs.filter((run) => run.status === 'awaiting_input').map((run) => ({
    runId: run.id,
    taskId: run.taskId,
    helperName: helperName(run),
    taskTitle: taskTitle(run),
  }))
  const recent = input.runs.slice(0, 20).map((run) => ({ runId: run.id, taskId: run.taskId, status: run.status }))
  return { helpers: [...input.helpers], cards, pending: null, attention, waiting, recent }
}
