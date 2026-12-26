/**
 * The capture box: one line, Enter, done. A note lands in `inbox/`; a task line starts with `!`, or says where it
 * goes: `#Project`, `@Agent`, `/personal`, `/due friday`. Typing `#`, `@` or `/` opens a list to pick from, and
 * the line under the box says where the task will land before it is sent. Lives on Home and in the ⌥Space popup.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { captureOptions, captureTrigger, parseCapture, type CaptureNames, type CaptureOption } from '../../../domain/capture'
import type { CaptureContext, CaptureResult } from '../../../shared/ipc'
import { InfoTip } from '../shell/InfoTip'
import { useWorkspaceActions } from '../tasks/context'

export function CaptureBox(props: { autoFocus?: boolean; context?: CaptureContext; onCaptured?: (result: CaptureResult) => void; onOpenPath?: (relativePath: string) => void; onOpenTask?: (taskId: string) => void; onDismiss?: () => void }) {
  const workspace = useWorkspaceActions()
  const [line, setLine] = useState('')
  const [caret, setCaret] = useState(0)
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState<CaptureResult | null>(null)
  const [picked, setPicked] = useState(0)
  const [closedAt, setClosedAt] = useState<string | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  // Where the caret goes once a choice is in the text: set in the same paint, so fast typing right after lands after the choice.
  const pendingCaret = useRef<number | null>(null)
  useLayoutEffect(() => {
    const at = pendingCaret.current
    const input = inputRef.current
    if (at === null || !input) return
    pendingCaret.current = null
    input.focus()
    input.setSelectionRange(at, at)
    setCaret(at)
  }, [line])

  const snapshot = workspace.snapshot
  const names: CaptureNames = useMemo(() => ({
    projects: (snapshot?.projects ?? []).filter((project) => !project.archived).map((project) => ({ id: project.id, name: project.name })),
    helpers: (snapshot?.helpers ?? []).map((helper) => ({ id: helper.id, name: helper.name })),
  }), [snapshot])
  const emojiOf = (projectId: string): string => {
    const icon = snapshot?.projects.find((project) => project.id === projectId)?.icon
    return icon && icon.kind === 'emoji' ? `${icon.value}\u00a0` : ''
  }

  const parsed = useMemo(() => parseCapture(line, names), [line, names])
  const isTask = parsed?.kind === 'task'

  // The list under the caret: what `#`, `@` or `/` right before it can become.
  const trigger = captureTrigger(line.slice(0, caret))
  const triggerKey = trigger ? `${trigger.start}:${trigger.mark}` : null
  const options: CaptureOption[] = trigger && triggerKey !== closedAt ? captureOptions(trigger, names) : []
  const menuOpen = options.length > 0
  useEffect(() => { setPicked(0) }, [triggerKey, trigger?.query])

  useEffect(() => {
    if (props.autoFocus) inputRef.current?.focus()
  }, [props.autoFocus])

  /** Puts a choice in place of the mark being typed and moves the caret after it; `#` or `@` at the end opens the next list. */
  const choose = (option: CaptureOption): void => {
    if (!trigger) return
    const before = line.slice(0, trigger.start)
    const after = line.slice(caret).replace(/^[^\s]*/, '')
    const next = `${before}${option.insert}${after.replace(/^\s+/, '')}`
    pendingCaret.current = before.length + option.insert.length
    setLine(next)
    setClosedAt(null)
  }

  /** The buttons under the box type the same marks a person would. */
  const insertMark = (mark: string): void => {
    const input = inputRef.current
    const at = input?.selectionStart ?? line.length
    const before = line.slice(0, at)
    const glue = before.length === 0 || /\s$/.test(before) ? '' : ' '
    const prefix = before.trim().length === 0 && !line.trimStart().startsWith('!') ? '!' : ''
    const next = `${prefix}${before}${glue}${mark}${line.slice(at)}`
    pendingCaret.current = prefix.length + before.length + glue.length + mark.length
    setLine(next)
    setClosedAt(null)
  }

  const submit = async (): Promise<void> => {
    if (!window.flow || busy || line.trim().length === 0) return
    setBusy(true)
    const result = await window.flow.capture(line, props.context)
    setBusy(false)
    setLast(result)
    if (result.ok) {
      setLine('')
      setCaret(0)
      if (result.kind === 'task') void workspace.refresh()
      props.onCaptured?.(result)
    }
    inputRef.current?.focus()
  }

  // Where the task will land, said before it is sent.
  const project = parsed?.kind === 'task' ? names.projects.find((item) => item.id === (parsed.projectId ?? props.context?.projectId)) : undefined
  const helper = parsed?.kind === 'task' ? names.helpers.find((item) => item.id === parsed.assigneeId) : undefined
  const area = parsed?.kind === 'task' ? parsed.area ?? props.context?.area ?? 'work' : 'work'
  const preview = parsed?.kind === 'task'
    ? [project ? `${emojiOf(project.id)}${project.name}` : 'Inbox', area === 'personal' ? 'Personal' : 'Work', helper ? `@${helper.name}` : null, parsed.dueDate ? `due ${parsed.dueDate}` : null, parsed.important ? 'important' : null, parsed.priority !== 'p2' ? parsed.priority.toUpperCase() : null].filter((part): part is string => part !== null)
    : null

  return (
    <div className="capture" data-testid="capture">
      <div className={`capture-row ${isTask ? 'capture-row-task' : ''}`}>
        <textarea
          ref={inputRef}
          className="capture-input"
          data-testid="capture-input"
          rows={1}
          placeholder="A thought, or a task: start with ! or #project"
          value={line}
          aria-autocomplete="list"
          aria-expanded={menuOpen}
          onChange={(event) => { setLine(event.target.value); setCaret(event.target.selectionStart ?? event.target.value.length) }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
          onKeyDown={(event) => {
            if (menuOpen) {
              if (event.key === 'ArrowDown') { event.preventDefault(); setPicked((value) => (value + 1) % options.length); return }
              if (event.key === 'ArrowUp') { event.preventDefault(); setPicked((value) => (value - 1 + options.length) % options.length); return }
              if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); choose(options[Math.min(picked, options.length - 1)]!); return }
              if (event.key === 'Escape') { event.preventDefault(); setClosedAt(triggerKey); return }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void submit()
            } else if (event.key === 'Escape') {
              event.preventDefault()
              if (line.length > 0) setLine('')
              else props.onDismiss?.()
            }
          }}
        />
        <InfoTip text="Enter saves. ! makes a task, !! an important one, !0 to !3 its priority. #project, @agent, /personal and /due friday say where it goes. ⌥Space opens this box from anywhere" />
        <button type="button" className="button-primary capture-go" data-testid="capture-go" disabled={busy || line.trim().length === 0} onClick={() => void submit()}>{busy ? '…' : 'Add'}</button>
        {menuOpen ? (
          <div className="slash-menu capture-menu" role="listbox" data-testid="capture-menu">
            {options.map((option, index) => (
              <button
                key={option.id}
                type="button"
                role="option"
                className="slash-item capture-option"
                data-testid="capture-option"
                aria-selected={index === picked}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setPicked(index)}
                onClick={() => choose(option)}
              >
                <span>{trigger?.mark === '#' ? emojiOf(option.id) : ''}{option.label}</span>
                {option.hint ? <span className="capture-option-hint">{option.hint}</span> : null}
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="capture-under">
        {preview ? (
          <p className="capture-preview" data-testid="capture-preview">→ {preview.join(' · ')}</p>
        ) : last && !last.ok ? (
          <p className="capture-note capture-note-error" role="alert" data-testid="capture-error">{last.message}</p>
        ) : last && last.ok ? (
          <p className="capture-note" data-testid="capture-done">
            {last.kind === 'task' ? (
              <>
                Task added to {last.place ?? 'the Inbox'}{' '}
                {last.taskId && props.onOpenTask ? <button type="button" className="link-button" data-testid="capture-open" onClick={() => props.onOpenTask?.(last.taskId!)}>Open</button> : null}
              </>
            ) : (
              <>
                Saved as <code>{last.relativePath}</code>{' '}
                {last.relativePath && props.onOpenPath ? <button type="button" className="link-button" data-testid="capture-open" onClick={() => props.onOpenPath?.(last.relativePath!)}>Open</button> : null}
              </>
            )}
          </p>
        ) : <span />}
        <span className="capture-tools">
          <button type="button" className="text-button capture-tool" data-testid="capture-project" title="Project" onMouseDown={(event) => event.preventDefault()} onClick={() => insertMark('#')}># Project</button>
          <button type="button" className="text-button capture-tool" data-testid="capture-assign" title="Agent" onMouseDown={(event) => event.preventDefault()} onClick={() => insertMark('@')}>@ Agent</button>
          <button type="button" className="text-button capture-tool" data-testid="capture-command" title="Personal, Work, due date" onMouseDown={(event) => event.preventDefault()} onClick={() => insertMark('/')}>/ More</button>
        </span>
      </div>
    </div>
  )
}
