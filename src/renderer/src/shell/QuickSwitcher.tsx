/** Go to…: a name typed, the best matches under it, Enter to be there. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { prepareItems, rankItems, recentItems, type SwitchHit, type SwitchItem, type SwitchKind } from '../../../domain/quick-switch'
import { entryLabel } from '../../../shared/note-label'
import type { QuickItemsResult } from '../../../shared/ipc'
import type { Selection } from '../../../shared/selection'
import { ALL_BOARD_ID, isFinished, projectBoardId } from '../../../shared/tasks'
import type { WorkspaceSnapshot } from '../../../shared/workspace'
import { FileIcon, NoteIcon, SearchIcon } from './icons'
import { NavIcon, type NavIconName } from './NavIcon'
import { ProjectIconView } from './ProjectIcon'

const SCREENS: Array<{ key: string; name: string; at: Selection }> = [
  { key: 'screen:home', name: 'Home', at: { kind: 'home' } },
  { key: 'screen:tasks', name: 'Tasks', at: { kind: 'board', boardId: ALL_BOARD_ID } },
  { key: 'screen:universe', name: 'Universe', at: { kind: 'graph' } },
  { key: 'screen:agents', name: 'Agents', at: { kind: 'agents' } },
  { key: 'screen:settings', name: 'Settings', at: { kind: 'settings' } },
]

const KIND_WORD: Partial<Record<SwitchKind, string>> = { canvas: 'Canvas', base: 'Base', pdf: 'PDF', task: 'Task', project: 'Project' }

/** The list as it was last read, shown at once while it is read again. */
let kept: { vault: string; files: QuickItemsResult['files'] } | null = null

function switchItems(files: QuickItemsResult['files'], workspace: WorkspaceSnapshot | null): SwitchItem[] {
  const tasks = workspace?.tasks ?? []
  const projects = workspace?.projects ?? []
  const taskPaths = new Set(tasks.map((task) => task.path))
  return [
    ...files.filter((file) => !taskPaths.has(file.path)).map((file): SwitchItem => {
      const name = file.path.split('/').pop() ?? file.path
      return { key: file.path, kind: file.kind, name: entryLabel(name, file.kind === 'note' ? 'note' : 'file').replace(/\.(canvas|base|pdf)$/i, ''), path: file.path, aliases: file.aliases }
    }),
    ...projects.map((project): SwitchItem => ({ key: projectBoardId(project.id), kind: 'project', name: project.name, path: null, aliases: [], quiet: project.archived })),
    ...tasks.map((task): SwitchItem => ({ key: `task:${task.id}`, kind: 'task', name: task.title, path: task.path, aliases: [], quiet: isFinished(task.status) })),
    ...SCREENS.map((screen): SwitchItem => ({ key: screen.key, kind: 'screen', name: screen.name, path: null, aliases: [] })),
  ]
}

function selectionFor(item: SwitchItem): Selection {
  switch (item.kind) {
    case 'project': return { kind: 'board', boardId: item.key }
    case 'task': return { kind: 'task', taskId: item.key.slice('task:'.length), boardId: null, origin: 'file' }
    case 'screen': return SCREENS.find((screen) => screen.key === item.key)!.at
    default: return { kind: item.kind, relativePath: item.path! }
  }
}

function marked(text: string, marks: ReadonlyArray<[number, number]>): ReactNode {
  if (marks.length === 0) return text
  const parts: ReactNode[] = []
  let at = 0
  marks.forEach(([from, to]) => {
    if (from > at) parts.push(text.slice(at, from))
    parts.push(<mark key={from}>{text.slice(from, to)}</mark>)
    at = to
  })
  parts.push(text.slice(at))
  return parts
}

export function QuickSwitcher(props: {
  vaultPath: string
  workspace: WorkspaceSnapshot | null
  recent: readonly string[]
  /** What is open now: left out of the list of the last opened. */
  current: string | null
  onOpen: (at: Selection, newTab: boolean) => void
  onCreate: (name: string) => void
  onClose: () => void
}) {
  const [files, setFiles] = useState<QuickItemsResult['files'] | null>(kept?.vault === props.vaultPath ? kept.files : null)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    void window.flow?.quickItems().then((result) => {
      if (cancelled || !result.ok) return
      kept = { vault: props.vaultPath, files: result.files }
      setFiles(result.files)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [props.vaultPath])
  const items = useMemo(() => prepareItems(switchItems(files ?? [], props.workspace)), [files, props.workspace])
  const name = query.trim()
  const hits = useMemo(() => (name.length === 0 ? recentItems(items, props.recent, props.current) : rankItems(items, name, props.recent)), [items, name, props.recent, props.current])
  const projects = useMemo(() => new Map((props.workspace?.projects ?? []).map((project) => [projectBoardId(project.id), project])), [props.workspace])
  const chosen = Math.min(at, Math.max(0, hits.length - 1))
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen, hits])
  const open = (hit: SwitchHit | undefined, newTab: boolean): void => {
    if (hit) props.onOpen(selectionFor(hit.item), newTab)
  }
  return (
    <div className="dialog-backdrop switcher-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) props.onClose() }}>
      <div className="switcher" role="dialog" aria-modal="true" aria-label="Go to" data-testid="switcher">
        <label className="switcher-field">
          <SearchIcon />
          <input
            data-testid="switcher-input"
            autoFocus
            value={query}
            placeholder="Go to a note, task or file"
            aria-label="Go to"
            role="combobox"
            aria-expanded="true"
            aria-controls="switcher-list"
            aria-activedescendant={hits.length > 0 ? `switcher-${chosen}` : undefined}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); setAt(0) }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (hits.length > 0) setAt((chosen + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length)
              } else if (event.key === 'Enter') {
                event.preventDefault()
                if (event.shiftKey) { if (name.length > 0) props.onCreate(name) }
                else open(hits[chosen], event.metaKey || event.ctrlKey)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                props.onClose()
              } else if (event.key === 'Tab') event.preventDefault()
            }}
          />
        </label>
        <div className="switcher-list" id="switcher-list" role="listbox" aria-label="Matches" ref={list}>
          {hits.map((hit, index) => {
            const { item } = hit
            const folder = item.path?.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : ''
            const project = projects.get(item.key)
            return (
              <div
                key={item.key}
                id={`switcher-${index}`}
                role="option"
                aria-selected={index === chosen}
                className="switcher-item"
                data-testid="switcher-item"
                data-key={item.key}
                onMouseMove={() => { if (index !== chosen) setAt(index) }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => open(hit, event.metaKey || event.ctrlKey)}
              >
                {project ? <ProjectIconView project={project} /> : item.kind === 'task' ? <NavIcon name="tasks" /> : item.kind === 'note' ? <NoteIcon /> : item.kind === 'screen' ? <NavIcon name={item.key.slice('screen:'.length) as NavIconName} /> : <FileIcon />}
                <span className="switcher-name">{hit.alias === null ? marked(item.name, hit.marks) : item.name}</span>
                {hit.alias !== null ? <span className="switcher-alias" data-testid="switcher-alias">{marked(hit.alias, hit.marks)}</span> : null}
                <span className="switcher-place">{[item.kind === 'task' ? '' : folder, KIND_WORD[item.kind] ?? ''].filter((part) => part.length > 0).join(' · ')}</span>
              </div>
            )
          })}
          {hits.length === 0 ? (
            <p className="switcher-empty" data-testid="switcher-empty">{files === null ? 'Reading the folder…' : name.length === 0 ? 'What you open shows up here' : 'Nothing by that name'}</p>
          ) : null}
        </div>
        <div className="switcher-keys" aria-hidden="true">
          <span><kbd>↩</kbd> Open</span>
          <span><kbd>⌘↩</kbd> In a new tab</span>
          {name.length > 0 ? <span><kbd>⇧↩</kbd> New note “{name.length > 28 ? `${name.slice(0, 28)}…` : name}”</span> : null}
        </div>
      </div>
    </div>
  )
}
