import { useEffect, useState } from 'react'
import type { DirectoryResult, TreeEntry } from '../../../shared/ipc'
import { DEFAULT_RIGHT, PROJECT_RIGHTS, type ProjectRight } from '../../../shared/project-rights'
import type { ProjectRecord } from '../../../shared/tasks'
import { TreeList } from '../shell/TreeList'
import { useWorkspaceActions } from './context'
import { Dialog } from './widgets'

/** What a project's page shows besides its board: the project's files, and what agents may do in it. */
export interface ProjectPageProps {
  files: Readonly<Record<string, { home: TreeEntry[]; related: TreeEntry[] }>>
  rights: Readonly<Record<string, ProjectRight>>
  listings: Readonly<Record<string, DirectoryResult>>
  expanded: ReadonlySet<string>
  onToggle: (relativePath: string) => void
  onOpen: (entry: TreeEntry) => void
  onNewNote: (folder: string) => void
  /** Null when saved, or what went wrong. */
  onRight: (projectId: string, right: ProjectRight) => Promise<string | null>
}

export function ProjectFilesView(props: { project: ProjectRecord; page: ProjectPageProps }) {
  const { project, page } = props
  const workspace = useWorkspaceActions()
  const files = page.files[project.id] ?? { home: [], related: [] }
  const [adding, setAdding] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState<string | null>(null)
  const added = project.folders ?? []
  const tree = { listings: page.listings, expanded: page.expanded, selectedPath: null, onToggle: page.onToggle, onOpen: page.onOpen }
  const save = async (folders: string[]): Promise<void> => {
    setError(null)
    const result = await workspace.run(() => window.flow!.updateProject({ id: project.id, folders }))
    if (result && !result.ok) { setError(result.message ?? 'That could not be saved'); return }
    setAdding(false)
    setPath('')
  }
  // Notes elsewhere, under the folder they lie in.
  const groups = new Map<string, TreeEntry[]>()
  for (const entry of files.related) {
    const folder = entry.relativePath.includes('/') ? entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/')) : 'The top of the folder'
    groups.set(folder, [...(groups.get(folder) ?? []), entry])
  }
  // The project's folders are open when its files are: one click less to see what is in them.
  const folders = files.home.filter((entry) => entry.kind === 'directory').map((entry) => entry.relativePath).join('\n')
  useEffect(() => {
    for (const path of folders.split('\n')) if (path && !page.expanded.has(path)) page.onToggle(path)
  }, [project.id, folders])
  const home = files.home.find((entry) => entry.kind === 'directory')
  return (
    <div className="project-files" data-testid="project-files">
      <section className="panel">
        <div className="panel-heading">
          <h2>Notes and files</h2>
          <span className="button-row">
            <button type="button" className="text-button" data-testid="project-add-folder" onClick={() => { setError(null); setAdding(true) }}>Add a folder</button>
            <button type="button" className="text-button" data-testid="project-new-note" onClick={() => page.onNewNote(home?.relativePath ?? '')}>New note</button>
          </span>
        </div>
        {files.home.length > 0 ? <TreeList parent="" entries={files.home.map((entry) => ({ ...entry }))} {...tree} /> : <p className="muted">No folder or note is named after this project yet. Add a folder, and its notes show here</p>}
        {added.length > 0 ? (
          <ul className="project-added">
            {added.map((item) => <li key={item}><span className="muted">Added: {item}</span> <button type="button" className="text-button" disabled={workspace.busy} onClick={() => void save(added.filter((other) => other !== item))}>Take out</button></li>)}
          </ul>
        ) : null}
      </section>
      {files.related.length > 0 ? (
        <section className="panel" data-testid="project-related">
          <div className="panel-heading">
            <h2>About {project.name} elsewhere</h2>
            <span className="muted">{files.related.length}</span>
          </div>
          {[...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([folder, entries]) => (
            <details key={folder} className="project-group" open={entries.length <= 12}>
              <summary>{folder} <span className="muted">{entries.length}</span></summary>
              <TreeList parent="" entries={entries} plain {...tree} />
            </details>
          ))}
        </section>
      ) : null}
      {adding ? (
        <Dialog title="Add a folder" testId="project-folder-dialog" onClose={() => setAdding(false)}>
          <label className="field">
            <span className="field-label">Folder or note, as it lies in the notes</span>
            <input className="text-input" data-testid="project-folder-path" autoFocus value={path} placeholder="business/research" onChange={(event) => setPath(event.target.value)} />
          </label>
          <p className="field-hint">Nothing is moved: it shows on this project’s page, and agents’ rights in the project cover it</p>
          {error ? <p className="banner" role="alert">{error}</p> : null}
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="project-folder-save" disabled={workspace.busy || path.trim().length === 0} onClick={() => void save([...added, path.trim()])}>Add</button>
            <button type="button" className="button-secondary" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </Dialog>
      ) : null}
    </div>
  )
}

/** What agents may do in this project, chosen where the project is. Wider rights are asked about once. */
export function ProjectRights(props: { projectId: string; page: ProjectPageProps }) {
  const right = props.page.rights[props.projectId] ?? DEFAULT_RIGHT
  const [ask, setAsk] = useState<ProjectRight | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setAsk(null); setError(null) }, [props.projectId])
  const save = async (next: ProjectRight): Promise<void> => {
    setError(await props.page.onRight(props.projectId, next))
    setAsk(null)
  }
  const hint = (id: ProjectRight): string => PROJECT_RIGHTS.find((item) => item.id === id)!.hint
  return (
    <>
      <label className="project-rights" title={hint(right)}>
        <span className="muted">Agents</span>
        <select className="text-input" data-testid="project-right" value={right} onChange={(event) => {
          const next = event.target.value as ProjectRight
          if (next === 'own') setAsk(next)
          else void save(next)
        }}>
          {PROJECT_RIGHTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
      </label>
      {error ? <span className="banner" role="alert">{error}</span> : null}
      {ask ? (
        <Dialog title="Let agents do this without asking?" testId="project-right-dialog" onClose={() => setAsk(null)}>
          <p>{hint(ask)}</p>
          <p className="muted">Every connected agent may then move this project’s tasks to Done. Files that steer agents (AGENTS.md, CLAUDE.md) and deletions still wait for you</p>
          <div className="button-row">
            <button type="button" className="button-primary" data-testid="project-right-yes" onClick={() => void save(ask)}>Allow</button>
            <button type="button" className="button-secondary" onClick={() => setAsk(null)}>Cancel</button>
          </div>
        </Dialog>
      ) : null}
    </>
  )
}
