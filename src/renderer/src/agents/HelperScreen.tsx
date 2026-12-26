import { useEffect, useState } from 'react'
import { connectionLabel, defaultZone, HELPER_PARALLEL_MAX, seesWholeFolder, WHOLE_FOLDER, zoneFoldersLabel, ZONE_MODE_LABEL, type ConnectionKind, type HelperInput, type HelperRecord, type ZoneMode } from '../../../shared/helpers'
import type { AgentsMdPlanView, ClaudeKeyStatus, GrokWebhookStatus } from '../../../shared/ipc'
import { connectionOf } from '../../../agents/adapter'
import { applyRole, ROLE_TEMPLATES, roleTemplate } from '../../../shared/roles'
import type { ProjectRecord } from '../../../shared/tasks'
import { useWorkspaceActions } from '../tasks/context'
import { Dialog } from '../tasks/widgets'
import { ConnectionMark } from './marks'

const KINDS: ConnectionKind[] = ['codex', 'claude', 'grok']

/** What each connection does with the user's notes, said plainly. */
export function connectionNote(kind: ConnectionKind): string {
  if (kind === 'codex') return 'Runs on this Mac with your Codex sign-in. Attached notes go to OpenAI'
  if (kind === 'claude') return 'Runs on this Mac with your own Anthropic API key. Attached notes go to Anthropic'
  return 'Sends the task to your Grok Bot by webhook. Attached notes go to xAI; the result stays in the bot’s chat'
}

export function HelperForm(props: {
  title: string
  testId: string
  initial: HelperInput
  projects: readonly ProjectRecord[]
  busy: boolean
  /** Offer the role templates: for a new helper, not when editing one. */
  roles?: boolean
  onClose: () => void
  onSubmit: (input: HelperInput) => Promise<string | null>
}) {
  const [draft, setDraft] = useState(props.initial)
  const [error, setError] = useState<string | null>(null)
  const connection = connectionOf(draft.connection)
  const whole = seesWholeFolder((draft.zone ?? defaultZone()).folders)
  return (
    <Dialog title={props.title} testId={props.testId} onClose={props.onClose}>
      {props.roles ? (
        <label className="field">
          <span className="field-label">Start from a role</span>
          <select
            className="text-input"
            data-testid="helper-role-template"
            defaultValue=""
            onChange={(event) => {
              const template = roleTemplate(event.target.value)
              if (template) setDraft(applyRole(draft, template))
            }}
          >
            <option value="">Write my own</option>
            {ROLE_TEMPLATES.map((template) => <option key={template.id} value={template.id}>{template.name} — {template.role}</option>)}
          </select>
          <span className="field-hint">A role fills the rest. Change anything after</span>
        </label>
      ) : null}
      <label className="field">
        <span className="field-label">Name</span>
        <input className="text-input" data-testid="helper-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Role</span>
        <input className="text-input" data-testid="helper-role" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value })} placeholder="A short description" />
      </label>
      <label className="field">
        <span className="field-label">Connection</span>
        <select className="text-input" data-testid="helper-connection" value={draft.connection} onChange={(event) => setDraft({ ...draft, connection: event.target.value as ConnectionKind })}>
          {KINDS.map((kind) => <option key={kind} value={kind}>{connectionLabel(kind)}</option>)}
        </select>
      </label>
      <p className="field-hint" data-testid="helper-connection-note">{connectionNote(draft.connection)}</p>
      {draft.connection === 'claude' ? <ClaudeKeyField /> : null}
      {draft.connection === 'grok' ? (
        <>
          <label className="field">
            <span className="field-label">Grok Bot</span>
            <input
              className="text-input"
              data-testid="helper-bot-name"
              value={draft.grok?.botName ?? ''}
              placeholder="The bot’s name in Grok"
              onChange={(event) => setDraft({ ...draft, grok: { botName: event.target.value, chatUrl: draft.grok?.chatUrl ?? null } })}
            />
          </label>
          <label className="field">
            <span className="field-label">Chat link</span>
            <input
              className="text-input"
              data-testid="helper-bot-chat"
              value={draft.grok?.chatUrl ?? ''}
              placeholder="Optional, https://…"
              onChange={(event) => setDraft({ ...draft, grok: { botName: draft.grok?.botName ?? '', chatUrl: event.target.value.length > 0 ? event.target.value : null } })}
            />
          </label>
          <p className="field-hint">The webhook address and key are added on the agent screen after saving. They stay on this Mac</p>
        </>
      ) : null}
      <label className="field">
        <span className="field-label">Instructions</span>
        <textarea className="text-input text-area" data-testid="helper-instructions" value={draft.instructions} onChange={(event) => setDraft({ ...draft, instructions: event.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Working folder</span>
        <input className="text-input" data-testid="helper-folder" value={draft.workingFolder ?? ''} placeholder="Optional, inside this vault" onChange={(event) => setDraft({ ...draft, workingFolder: event.target.value.length > 0 ? event.target.value : null })} />
      </label>
      <label className="field">
        <span className="field-label">Model</span>
        <input className="text-input" data-testid="helper-model" value={draft.model ?? ''} placeholder="Optional" onChange={(event) => setDraft({ ...draft, model: event.target.value.length > 0 ? event.target.value : null })} />
      </label>
      {connection.startable ? (
        <>
          <label className="field">
            <span className="field-label">Tasks at once</span>
            <select
              className="text-input"
              data-testid="helper-parallel"
              value={draft.parallelLimit}
              onChange={(event) => setDraft({ ...draft, parallelLimit: Number(event.target.value) })}
            >
              {Array.from({ length: HELPER_PARALLEL_MAX }, (_, index) => index + 1).map((count) => (
                <option key={count} value={count}>{count}</option>
              ))}
            </select>
          </label>
          <p className="field-hint">Other tasks wait in a queue</p>
          <label className="check-row">
            <input
              type="checkbox"
              data-testid="helper-auto-pickup"
              checked={draft.autoPickup}
              onChange={(event) => setDraft({ ...draft, autoPickup: event.target.checked })}
            />
            <span>Pick up tasks assigned to this agent</span>
          </label>
          <p className="field-hint">A Backlog task assigned here starts by itself. Each run is billed by the provider</p>
        </>
      ) : null}
      <fieldset className="field" data-testid="helper-zone">
        <legend className="field-label">Access</legend>
        <p className="field-hint">What an app connected as this agent may touch</p>
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="helper-zone-whole"
            checked={whole}
            onChange={(event) => setDraft({ ...draft, zone: { ...(draft.zone ?? defaultZone()), folders: event.target.checked ? [WHOLE_FOLDER] : [] } })}
          />
          <span>The whole folder, with everything added later</span>
        </label>
        {whole ? null : <label className="field">
          <span className="field-label">Folders, one per line</span>
          <textarea
            className="text-input"
            data-testid="helper-zone-folders"
            rows={3}
            value={(draft.zone ?? defaultZone()).folders.join('\n')}
            placeholder="Clients/Acme"
            onChange={(event) => setDraft({ ...draft, zone: { ...(draft.zone ?? defaultZone()), folders: event.target.value.split('\n') } })}
          />
          {(draft.zone ?? defaultZone()).folders.every((folder) => folder.trim().length === 0) ? <span className="field-hint">With no folders this agent sees no notes</span> : null}
        </label>}
        <label className="field">
          <span className="field-label">May</span>
          <select
            className="text-input"
            data-testid="helper-zone-mode"
            value={(draft.zone ?? defaultZone()).mode}
            onChange={(event) => setDraft({ ...draft, zone: { ...(draft.zone ?? defaultZone()), mode: event.target.value as ZoneMode } })}
          >
            <option value="read">Read only</option>
            <option value="propose">Read and change notes</option>
            <option value="propose_and_log">Read, change notes, and add to project journals</option>
          </select>
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            data-testid="helper-zone-meetings"
            checked={(draft.zone ?? defaultZone()).meetings}
            onChange={(event) => setDraft({ ...draft, zone: { ...(draft.zone ?? defaultZone()), meetings: event.target.checked } })}
          />
          <span>May read meetings of its projects</span>
        </label>
        <p className="field-hint">Meetings can hold private conversations</p>
      </fieldset>
      {props.projects.length > 0 ? (
        <fieldset className="field">
          <legend className="field-label">Projects</legend>
          {props.projects.filter((project) => !project.archived).map((project) => (
            <label key={project.id} className="check-row">
              <input
                type="checkbox"
                data-testid="helper-project"
                data-project={project.name}
                checked={draft.projectIds.includes(project.id)}
                onChange={(event) => {
                  const projectIds = event.target.checked
                    ? [...draft.projectIds, project.id]
                    : draft.projectIds.filter((id) => id !== project.id)
                  setDraft({ ...draft, projectIds })
                }}
              />
              <span>{project.name}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
      {error ? <p className="banner" role="alert">{error}</p> : null}
      <div className="button-row">
        <button
          type="button"
          className="button-primary"
          data-testid="helper-submit"
          disabled={props.busy || draft.name.trim().length === 0}
          onClick={() => {
            void props.onSubmit(draft).then((message) => {
              if (message) setError(message)
            })
          }}
        >
          Save agent
        </button>
      </div>
    </Dialog>
  )
}

/**
 * The AGENTS.md block for connected apps. Karto shows exactly what it would write, file by file, and
 * writes only on Write; the user's own text in those files is never touched.
 */
function AgentsMdPanel(props: { helperId: string; folders: string[] }) {
  const [plan, setPlan] = useState<AgentsMdPlanView | null>(null)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const where = props.folders.length > 0 && !seesWholeFolder(props.folders) ? props.folders.map((folder) => `${folder}/AGENTS.md`).join(', ') : 'AGENTS.md at the root of this folder'
  const preview = async (): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      setPlan(await window.flow!.agentsMdPlan(props.helperId))
      setOpen(true)
    } finally {
      setBusy(false)
    }
  }
  const write = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.flow!.agentsMdApply(props.helperId)
      setMessage(result.message)
      if (result.ok) setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel" data-testid="agents-md">
      <h2>Instructions file for connected apps</h2>
      <p className="field-hint">Karto keeps one block with this agent’s access and rules in {where}. Your own text in the file stays.</p>
      {message ? <p className="banner" role="status" data-testid="agents-md-message">{message}</p> : null}
      {open && plan ? (
        <div className="review-card" data-testid="agents-md-preview">
          {plan.changes.length === 0 ? <p>Everything is already up to date</p> : null}
          {plan.changes.map((change) => (
            <div key={change.path} data-testid="agents-md-change" data-path={change.path}>
              <p><strong>{change.path}</strong>{change.isNew ? ' (new file)' : ''} — {change.reason}</p>
              <pre className="config-preview">{change.diff}</pre>
            </div>
          ))}
          {plan.notes.map((note) => <p key={note} className="field-hint">{note}</p>)}
          <div className="button-row">
            {plan.changes.length > 0 ? <button type="button" className="button-primary" data-testid="agents-md-write" disabled={busy} onClick={() => void write()}>Write {plan.changes.length === 1 ? 'this file' : `${plan.changes.length} files`}</button> : null}
            <button type="button" className="button-secondary" data-testid="agents-md-cancel" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="button-row">
          <button type="button" className="button-secondary" data-testid="agents-md-preview-button" disabled={busy} onClick={() => void preview()}>Show what Karto would write…</button>
        </div>
      )}
    </section>
  )
}

export function helperInput(helper?: HelperRecord): HelperInput {
  return {
    name: helper?.name ?? '',
    role: helper?.role ?? '',
    connection: helper?.connection ?? 'codex',
    projectIds: helper?.projectIds ?? [],
    workingFolder: helper?.workingFolder ?? null,
    instructions: helper?.instructions ?? '',
    model: helper?.model ?? null,
    parallelLimit: helper?.parallelLimit ?? 1,
    autoPickup: helper?.autoPickup ?? false,
    grok: helper?.grok ?? null,
    zone: helper?.zone ?? defaultZone(),
  }
}

export function HelperScreen(props: { helperId: string }) {
  const workspace = useWorkspaceActions()
  const helper = workspace.snapshot?.helpers.find((item) => item.id === props.helperId) ?? null
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!helper) {
    return (
      <div className="view" data-testid="helper-screen">
        <h1>Agent missing</h1>
        <p>This agent is no longer in the folder. Tasks that named it still keep that id</p>
      </div>
    )
  }
  const connection = connectionOf(helper.connection)
  return (
    <div className="view" data-testid="helper-screen">
      <header className="view-header">
        <div className="view-title">
          <h1><ConnectionMark kind={helper.connection} size={22} /> {helper.name}</h1>
          <p className="subtitle">{connection.label}{helper.role ? ` · ${helper.role}` : ''}</p>
        </div>
      </header>
      <section className="panel">
        <h2>Connection</h2>
        <p>{connection.startable ? `${connection.label} can start from a task` : connection.unavailableReason}</p>
        <p>{connectionNote(helper.connection)}</p>
        {helper.connection === 'claude' ? <ClaudeKeyField /> : null}
        {helper.connection === 'grok' && helper.grok ? (
          <>
            <p data-testid="helper-bot">Sends to the Grok Bot “{helper.grok.botName}”.</p>
            <GrokWebhookField helperId={helper.id} />
            {helper.grok.chatUrl ? (
              <div className="button-row">
                <button type="button" className="button-secondary" data-testid="open-bot-chat" onClick={() => void window.flow?.openBotChat(helper.id)}>Open chat</button>
              </div>
            ) : null}
          </>
        ) : null}
        <p data-testid="helper-zone-summary">
          Connected apps: {zoneFoldersLabel(helper.zone.folders)} · {ZONE_MODE_LABEL[helper.zone.mode]}{helper.zone.meetings ? ' · meetings of its projects' : ''}
        </p>
        {connection.startable ? (
          <p data-testid="helper-limits">
            {helper.parallelLimit === 1 ? 'Works on one task at a time' : `Works on up to ${helper.parallelLimit} tasks at a time`}
            {' '}
            {helper.autoPickup ? 'Picks up Backlog tasks assigned to it' : 'Starts only when you press Start'}
          </p>
        ) : null}
        {helper.workingFolder ? <p>Working folder: {helper.workingFolder}</p> : <p>No working folder. Each run uses only the files you attach</p>}
        {helper.instructions ? <p>{helper.instructions}</p> : null}
      </section>
      <section className="panel">
        <h2>Seen so far</h2>
        <p>{helper.observed ? observedLine(helper.observed) : 'Nothing has been confirmed on a real run yet'}</p>
      </section>
      <AgentsMdPanel helperId={helper.id} folders={helper.zone.folders} />
      {error ? <p className="banner" role="alert">{error}</p> : null}
      <div className="button-row">
        <button type="button" className="button-secondary" data-testid="edit-helper" onClick={() => setEditing(true)}>Edit</button>
        <button
          type="button"
          className="button-secondary"
          data-testid="delete-helper"
          onClick={() => {
            if (!window.flow) return
            void workspace.run(() => window.flow!.deleteHelper(helper.id)).then((result) => {
              if (result && !result.ok) setError(result.message ?? 'The agent could not be removed')
            })
          }}
        >
          Remove agent
        </button>
      </div>
      {editing ? (
        <HelperForm
          title="Edit agent"
          testId="edit-helper-dialog"
          initial={helperInput(helper)}
          projects={workspace.snapshot?.projects ?? []}
          busy={workspace.busy}
          onClose={() => setEditing(false)}
          onSubmit={async (input) => {
            if (!window.flow) return 'Karto is not ready'
            const result = await workspace.run(() => window.flow!.updateHelper(helper.id, input))
            if (!result) return 'The agent could not be saved'
            if (!result.ok) return result.message ?? 'The agent could not be saved'
            setEditing(false)
            return null
          }}
        />
      ) : null}
    </div>
  )
}

/** The Anthropic API key used by every Claude helper on this Mac. The window never sees the key, only whether one is saved. */
function ClaudeKeyField() {
  const [status, setStatus] = useState<ClaudeKeyStatus | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!window.flow) return
    void window.flow.claudeKeyStatus().then(setStatus)
  }, [])
  const act = (call: () => Promise<ClaudeKeyStatus>): void => {
    setBusy(true)
    void call().then((next) => {
      setStatus(next)
      if (next.saved) setDraft('')
    }).finally(() => setBusy(false))
  }
  return (
    <div className="field" data-testid="claude-key">
      <span className="field-label">Anthropic API key</span>
      {status?.saved ? (
        <div className="button-row">
          <span data-testid="claude-key-saved">Saved in this Mac's Keychain</span>
          <button type="button" className="button-secondary" disabled={busy} data-testid="claude-key-remove" onClick={() => act(() => window.flow!.clearClaudeKey())}>Remove key</button>
        </div>
      ) : (
        <div className="button-row">
          <input
            className="text-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            data-testid="claude-key-input"
            placeholder="sk-ant-…"
            value={draft}
            disabled={busy || status?.available === false}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="button" className="button-secondary" disabled={busy || draft.trim().length === 0} data-testid="claude-key-save" onClick={() => act(() => window.flow!.saveClaudeKey(draft))}>Save key</button>
        </div>
      )}
      <p className="field-hint">{status?.message ?? 'Create a key at console.anthropic.com. It stays on this Mac, out of your folder'}</p>
    </div>
  )
}

/** A Grok Bot routine's webhook for this helper. The window sees only the host, never the key. */
function GrokWebhookField(props: { helperId: string }) {
  const [status, setStatus] = useState<GrokWebhookStatus | null>(null)
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!window.flow) return
    void window.flow.grokWebhookStatus(props.helperId).then(setStatus)
  }, [props.helperId])
  const act = (call: () => Promise<GrokWebhookStatus>): void => {
    setBusy(true)
    void call().then((next) => {
      setStatus(next)
      if (next.saved) {
        setUrl('')
        setKey('')
      }
    }).finally(() => setBusy(false))
  }
  return (
    <div className="field" data-testid="grok-webhook">
      <span className="field-label">Routine webhook</span>
      {status?.saved ? (
        <div className="button-row">
          <span data-testid="grok-webhook-saved">Saved for {status.host} in this Mac’s Keychain.</span>
          <button type="button" className="button-secondary" disabled={busy} data-testid="grok-webhook-remove" onClick={() => act(() => window.flow!.clearGrokWebhook(props.helperId))}>Remove webhook</button>
        </div>
      ) : (
        <>
          <input className="text-input" data-testid="grok-webhook-url" placeholder="POST to: https://…" spellCheck={false} value={url} disabled={busy || status?.available === false} onChange={(event) => setUrl(event.target.value)} />
          <div className="button-row">
            <input className="text-input" type="password" autoComplete="off" spellCheck={false} data-testid="grok-webhook-key" placeholder="Key" value={key} disabled={busy || status?.available === false} onChange={(event) => setKey(event.target.value)} />
            <button type="button" className="button-secondary" disabled={busy || url.trim().length === 0 || key.trim().length === 0} data-testid="grok-webhook-save" onClick={() => act(() => window.flow!.saveGrokWebhook(props.helperId, url, key))}>Save webhook</button>
          </div>
        </>
      )}
      <p className="field-hint">{status?.message ?? 'In Grok, ask the bot to add a webhook trigger to its routine, then copy “POST to” and the key from the routine’s Webhook section'}</p>
    </div>
  )
}

function observedLine(observed: NonNullable<HelperRecord['observed']>): string {
  const seen = [
    observed.liveEvents ? 'live events' : null,
    observed.plan ? 'a plan' : null,
    observed.approvals ? 'a question or approval' : null,
    observed.interrupt ? 'a stop' : null,
    observed.subagentTree ? 'a nested agent' : null,
    observed.resultDelivery ? 'a result' : null,
  ].filter((item): item is string => item !== null)
  if (seen.length === 0) return 'A run finished without those details'
  return `This connection has shown ${seen.join(', ')}. Resume is not offered`
}
