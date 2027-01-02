import { InfoTip } from './InfoTip'
import { NavIcon } from './NavIcon'
import { UpdateNotice } from './UpdateNotice'
import { useEffect, useMemo, useState } from 'react'
import { findPage, type PageNode } from '../../../domain/pages'
import { PageTree } from './PageTree'
import { searchWorkspace } from '../../../domain/workspace-search'
import type { DirectoryResult, SearchResult, TreeEntry, VaultSession } from '../../../shared/ipc'
import { useActivity } from '../agents/activity-context'
import { HelperForm, helperInput } from '../agents/HelperScreen'
import { pillTone } from '../agents/ActivityPanel'
import { entryPathLabel } from '../../../shared/note-label'
import { ALL_BOARD_ID, projectBoardId } from '../../../shared/tasks'
import { ProjectIconView } from './ProjectIcon'
import type { SidebarDrop, SidebarList, SidebarRow } from '../../../shared/place'
import { Sortable } from './Sortable'
import { TreeList } from './TreeList'
import { useBlockedCount } from '../today/Waiting'
import { useWorkspaceActions } from '../tasks/context'
import { Dialog } from '../tasks/widgets'
import {
  ChevronIcon,
  FileIcon,
  FolderIcon,
  NoteIcon,
  PlusIcon,
  SearchIcon,
} from './icons'
import type { Selection } from './selection'
import type { PinnedPage } from '../../../shared/share'
import { SharedPages } from '../share/SharedPages'


export function Sidebar(props: {
  session: VaultSession
  query: string
  onQuery: (value: string) => void
  tags: ReadonlyArray<{ tag: string; count: number }>
  /** Getting started progress while the checklist is shown; null once done or hidden. */
  setup: { done: number; total: number } | null
  /** A meeting source is linked to this folder; without one the Meetings item is not shown. */
  meetings: boolean
  searchResult: SearchResult | null
  searching: boolean
  selection: Selection
  listings: Readonly<Record<string, DirectoryResult>>
  expanded: ReadonlySet<string>
  onHome: () => void
  /** Each project's own files, by project id. */
  projectFiles: Readonly<Record<string, { home: TreeEntry[]; related: TreeEntry[] }>>
  /** Each project's pages, by project id. */
  projectPages: Readonly<Record<string, PageNode>>
  onOpenPage: (page: PageNode) => void
  /** A new page inside `parent` (a page's note path), or inside the project's own page when null. */
  onAddPage: (projectId: string, parent: string | null) => void
  /** A row dragged beside another, or into a project, a page or a folder. */
  onDropRow: (row: SidebarRow, drop: SidebarDrop) => void
  onAgents: () => void
  onMeetings: () => void
  onGraph: () => void
  onNewNote: () => void
  onBoard: (boardId: string) => void
  onSettings: () => void
  onToggle: (relativePath: string) => void
  onOpen: (entry: TreeEntry) => void
  onTask: (taskId: string) => void
  onHelper: (helperId: string) => void
  onShared: (page: PinnedPage) => void
  onSharedRemoved: (id: string) => void
}) {
  const workspace = useWorkspaceActions()
  const hits = useMemo(() => searchWorkspace(props.query, workspace.snapshot), [props.query, workspace.snapshot])
  const [openProjects, setOpenProjects] = useState<ReadonlySet<string>>(new Set())
  const toggleProject = (id: string): void => setOpenProjects((current) => {
    const next = new Set(current)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const [openPages, setOpenPages] = useState<ReadonlySet<string>>(new Set())
  const togglePage = (path: string): void => setOpenPages((current) => {
    const next = new Set(current)
    if (!next.delete(path)) next.add(path)
    return next
  })
  const [creatingProject, setCreatingProject] = useState(false)
  const [projectName, setProjectName] = useState('')
  const [projectError, setProjectError] = useState<string | null>(null)
  const searchingNow = props.query.trim().length > 0
  const selectedPath = props.selection.kind === 'note' || props.selection.kind === 'folder' || props.selection.kind === 'canvas' || props.selection.kind === 'base' ? props.selection.relativePath : null
  const selectedBoard = props.selection.kind === 'board'
    ? props.selection.boardId
    : props.selection.kind === 'task' && props.selection.origin === 'board'
      ? props.selection.boardId
      : null
  const projects = workspace.snapshot?.projects ?? []
  // The open page shows in the tree: its project and the pages above it are opened.
  useEffect(() => {
    if (!selectedPath) return
    const found = findPage(props.projectPages, selectedPath)
    if (!found) return
    setOpenProjects((current) => (current.has(found.projectId) ? current : new Set([...current, found.projectId])))
    const above = found.trail.slice(1, -1).map((page) => page.notePath)
    if (above.length > 0) setOpenPages((current) => (above.every((path) => current.has(path)) ? current : new Set([...current, ...above])))
  }, [selectedPath, props.projectPages])
  const activeProjects = projects.filter((project) => !project.archived)
  // What lies in a project is shown there, not again among the other notes.
  const ownedPaths = useMemo(() => new Set(activeProjects.flatMap((project) => (props.projectFiles[project.id]?.home ?? []).map((entry) => entry.relativePath))), [props.projectFiles, projects])
  const archivedProjects = projects.filter((project) => project.archived)
  // Home counts only what stops an agent until the person answers; Tasks counts finished work waiting for a look.
  const blocked = useBlockedCount()
  const inReview = (workspace.snapshot?.tasks ?? []).filter((task) => task.status === 'review').length
  return (
    <aside data-region="sidebar" className="sidebar">
      <div className="sidebar-top">
        <label className="search">
          <SearchIcon />
          <span className="sr-only">Search notes and file names</span>
          <input
            id="flow-search"
            data-testid="search-input"
            value={props.query}
            onChange={(event) => props.onQuery(event.target.value)}
            placeholder="Search"
            disabled={props.session.state !== 'ready'}
            autoComplete="off"
            spellCheck={false}
            aria-describedby="search-hint"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && props.query.length > 0) {
                event.preventDefault()
                props.onQuery('')
              }
            }}
          />
          {searchingNow ? (
            <button type="button" className="search-clear" data-testid="search-clear" aria-label="Clear the search" onClick={() => props.onQuery('')}>×</button>
          ) : null}
        </label>
        <span id="search-hint" className="sr-only">Searches note text and file names. It does not change files</span>
      </div>
      {/* While a search is on, the results are all the sidebar shows: the rest of the menu would push them out of sight. */}
      <div className="sidebar-scroll" data-searching={searchingNow ? 'true' : undefined}>
        {props.setup ? (
          <button type="button" className="setup-row" data-testid="setup-progress" onClick={props.onHome}>
            <NavIcon name="start" />
            <span className="setup-row-label">Getting started</span>
            <span className="setup-row-count">{props.setup.done} of {props.setup.total}</span>
          </button>
        ) : null}
        <nav className="nav" aria-label="Karto">
          <button type="button" className="nav-button" data-testid="nav-home" aria-current={props.selection.kind === 'home' || props.selection.kind === 'today' ? 'page' : undefined} onClick={props.onHome}>
            <NavIcon name="home" />
            <span>Home</span>
            {blocked > 0 ? <span className="nav-count nav-count-blocked" data-testid="blocked-count" title="Agents waiting for your answer">{blocked}</span> : null}
          </button>
          <button type="button" className="nav-button" data-testid="nav-all-tasks" aria-current={(selectedBoard !== null && !selectedBoard.startsWith('project:')) || props.selection.kind === 'reviews' ? 'page' : undefined} onClick={() => props.onBoard(ALL_BOARD_ID)}>
            <NavIcon name="tasks" />
            <span>Tasks</span>
            {inReview > 0 ? <span className="nav-count" data-testid="review-count" title="Tasks in Review">{inReview}</span> : null}
          </button>
          <button type="button" className="nav-button" data-testid="nav-graph" aria-current={props.selection.kind === 'graph' ? 'page' : undefined} disabled={props.session.state !== 'ready'} onClick={props.onGraph}>
            <NavIcon name="universe" />
            <span>Universe</span>
          </button>
          {props.meetings || props.selection.kind === 'meetings' ? (
            <button type="button" className="nav-button" data-testid="nav-meetings" aria-current={props.selection.kind === 'meetings' ? 'page' : undefined} onClick={props.onMeetings}>
              <NavIcon name="meetings" />
              <span>Meetings</span>
            </button>
          ) : null}
          <div className="section-row" data-tour="projects">
            <h2 className="section-label">Projects</h2>
            <button
              type="button"
              className="icon-button"
              data-testid="new-project"
              aria-label="New project"
              disabled={props.session.state !== 'ready'}
              onClick={() => {
                setProjectName('')
                setProjectError(null)
                setCreatingProject(true)
              }}
            >
              <PlusIcon />
            </button>
          </div>
          {activeProjects.map((project) => {
            const root = props.projectPages[project.id]
            const pages = root?.children ?? []
            const open = openProjects.has(project.id)
            const inside: Extract<SidebarList, { kind: 'pages' }> | null = root ? { kind: 'pages', projectId: project.id, parent: root.notePath, folder: root.folderPath } : null
            return (
              <Sortable key={project.id} as="div" item={{ list: { kind: 'projects' }, id: project.id, path: '', kind: 'project' }} into={inside} rowClass="project-row" onDrop={props.onDropRow} row={<>
                  <button
                    type="button"
                    className="nav-button"
                    data-testid="nav-project"
                    data-project-name={project.name}
                    aria-current={selectedBoard === projectBoardId(project.id) ? 'page' : undefined}
                    onClick={() => props.onBoard(projectBoardId(project.id))}
                  >
                    <ProjectIconView project={project} />
                    <span className="tree-label">{project.name}</span>
                  </button>
                  <button type="button" className="icon-button page-add project-page-add" data-testid="project-page-add" title="Add a page" aria-label={`Add a page to ${project.name}`} disabled={props.session.state !== 'ready'} onClick={() => {
                    setOpenProjects((current) => new Set([...current, project.id]))
                    props.onAddPage(project.id, null)
                  }}>
                    <PlusIcon />
                  </button>
                  {pages.length > 0 ? (
                    <button type="button" className="chevron project-chevron" data-testid="project-files-toggle" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the pages of ${project.name}`} onClick={() => toggleProject(project.id)}>
                      <ChevronIcon expanded={open} />
                    </button>
                  ) : null}
                </>}>
                {open && inside && pages.length > 0 ? (
                  <div className="project-tree" data-testid="project-tree">
                    <PageTree
                      pages={pages}
                      list={inside}
                      onDrop={props.onDropRow}
                      open={openPages}
                      selectedPath={selectedPath}
                      onToggle={togglePage}
                      onOpen={props.onOpenPage}
                      onAdd={(page) => {
                        setOpenPages((current) => new Set([...current, page.notePath]))
                        props.onAddPage(project.id, page.notePath)
                      }}
                    />
                  </div>
                ) : null}
              </Sortable>
            )
          })}
          {archivedProjects.length > 0 ? <p className="section-hint">Archived</p> : null}
          {archivedProjects.map((project) => (
            <button
              key={project.id}
              type="button"
              className="nav-button"
              data-testid="nav-project-archived"
              aria-current={selectedBoard === projectBoardId(project.id) ? 'page' : undefined}
              onClick={() => props.onBoard(projectBoardId(project.id))}
            >
              <ProjectIconView project={project} />
              <span className="tree-label">{project.name}</span>
            </button>
          ))}
          {searchingNow ? (
            <div data-search-keep="true" data-testid="search-groups">
              {hits.projects.length > 0 ? (
                <>
                  <div className="section-row"><h2 className="section-label">Projects · {hits.projects.length}</h2></div>
                  {hits.projects.map((project) => (
                    <button key={project.id} type="button" className="nav-button" data-testid="search-project" aria-current={selectedBoard === projectBoardId(project.id) ? 'page' : undefined} onClick={() => props.onBoard(projectBoardId(project.id))}>
                      <ProjectIconView project={project} />
                      <span className="tree-label">{project.name}</span>
                      {project.archived ? <span className="search-kind">archived</span> : null}
                    </button>
                  ))}
                </>
              ) : null}
              {hits.tasks.length > 0 ? (
                <>
                  <div className="section-row"><h2 className="section-label">Tasks · {hits.tasks.length + hits.moreTasks}</h2></div>
                  {hits.tasks.map((task) => {
                    const project = projects.find((item) => item.id === task.projectId)
                    return (
                      <button key={task.id} type="button" className="nav-button search-task" data-testid="search-task" data-done={task.status === 'done' ? 'true' : undefined} aria-current={props.selection.kind === 'task' && props.selection.taskId === task.id ? 'page' : undefined} onClick={() => props.onTask(task.id)}>
                        <span className="search-hit">
                          <span className="tree-label">{task.title}</span>
                          <span className="search-snippet">{[project ? project.name : 'Inbox', STATUS_WORD[task.status] ?? task.status].join(' · ')}</span>
                        </span>
                      </button>
                    )
                  })}
                  {hits.moreTasks > 0 ? <p className="section-hint">And {hits.moreTasks} more: add a word to narrow it</p> : null}
                </>
              ) : null}
              {hits.helpers.length > 0 ? (
                <>
                  <div className="section-row"><h2 className="section-label">Agents · {hits.helpers.length}</h2></div>
                  {hits.helpers.map((helper) => (
                    <button key={helper.id} type="button" className="nav-button" data-testid="search-helper" onClick={() => props.onHelper(helper.id)}>
                      <span className="tree-label">@{helper.name}</span>
                    </button>
                  ))}
                </>
              ) : null}
            </div>
          ) : null}
          <SharedPages selectedId={props.selection.kind === 'shared' ? props.selection.id : null} onOpen={props.onShared} onRemoved={props.onSharedRemoved} />
          <div className="section-row" data-search-keep="true" data-tour="notes">
            <h2 className="section-label" data-testid="knowledge-label">{searchingNow ? (props.searchResult?.ok ? `Pages · ${props.searchResult.matches.length}${props.searchResult.truncated ? '+' : ''}` : 'Pages') : 'Other notes'}</h2>
            <button
              type="button"
              className="icon-button"
              data-testid="new-note"
              aria-label="New note"
              disabled={props.session.state !== 'ready'}
              onClick={props.onNewNote}
            >
              <PlusIcon />
            </button>
          </div>
          <div data-testid="knowledge" data-search-keep="true">
            {searchingNow ? (
              <SearchList result={props.searchResult} searching={props.searching} selectedPath={selectedPath} onOpen={props.onOpen} />
            ) : (
              <Knowledge
                session={props.session}
                hidden={ownedPaths}
                listings={props.listings}
                expanded={props.expanded}
                selectedPath={selectedPath}
                onToggle={props.onToggle}
                onOpen={props.onOpen}
                onDrop={props.onDropRow}
              />
            )}
          </div>
          {props.tags.length > 0 ? (
            <>
              {/* A search by tag keeps the tags in view: a second click on the chip is how it is taken off. */}
              <details className="tags-fold" data-testid="tags-fold" open={props.query.trim().startsWith('#') || undefined} data-search-keep={props.query.trim().startsWith('#') ? 'true' : undefined}>
              <summary className="section-label">Tags</summary>
              <div className="tag-cloud" data-testid="tag-cloud">
                {props.tags.slice(0, 40).map((item) => (
                  <button
                    key={item.tag}
                    type="button"
                    className="tag-chip"
                    data-testid="tag-chip"
                    data-tag={item.tag}
                    aria-pressed={props.query.trim().toLowerCase() === `#${item.tag}`}
                    onClick={() => props.onQuery(props.query.trim().toLowerCase() === `#${item.tag}` ? '' : `#${item.tag}`)}
                  >
                    #{item.tag}<span className="tag-count">{item.count}</span>
                  </button>
                ))}
              </div>
              </details>
            </>
          ) : null}
        </nav>
      </div>
      <UpdateNotice />
      <div className="sidebar-footer">
        <button type="button" className="nav-button" data-testid="nav-agents" aria-current={props.selection.kind === 'agents' ? 'page' : undefined} onClick={props.onAgents}>
          <NavIcon name="agents" />
          <span>Agents</span>
        </button>
        <button type="button" className="nav-button" data-testid="nav-settings" aria-current={props.selection.kind === 'settings' ? 'page' : undefined} onClick={props.onSettings}>
          <NavIcon name="settings" />
          <span>Settings</span>
        </button>
      </div>
      {creatingProject ? (
        <Dialog title="New project" testId="new-project-dialog" onClose={() => setCreatingProject(false)}>
          <label className="field">
            <span className="field-label">Project name</span>
            <input className="text-input" data-testid="project-name" value={projectName} onChange={(event) => setProjectName(event.target.value)} />
          </label>
          {projectError ? <p className="banner" role="alert">{projectError}</p> : null}
          <div className="button-row">
            <button
              type="button"
              className="button-primary"
              data-testid="create-project-submit"
              disabled={workspace.busy || projectName.trim().length === 0}
              onClick={() => {
                if (!window.flow) return
                void workspace.run(() => window.flow!.createProject({ name: projectName })).then((result) => {
                  if (!result) return
                  if (!result.ok) {
                    setProjectError(result.message ?? 'The project could not be saved')
                    return
                  }
                  setCreatingProject(false)
                  if (result.createdProjectId) props.onBoard(projectBoardId(result.createdProjectId))
                })
              }}
            >
              {workspace.busy ? 'Saving…' : 'Create project'}
            </button>
            <button type="button" className="button-secondary" onClick={() => setCreatingProject(false)}>Cancel</button>
          </div>
        </Dialog>
      ) : null}
    </aside>
  )
}

function Knowledge(props: {
  hidden: ReadonlySet<string>
  session: VaultSession
  listings: Readonly<Record<string, DirectoryResult>>
  expanded: ReadonlySet<string>
  selectedPath: string | null
  onToggle: (relativePath: string) => void
  onOpen: (entry: TreeEntry) => void
  onDrop: (row: SidebarRow, drop: SidebarDrop) => void
}) {
  if (props.session.state === 'none') return <p className="section-hint">No folder open</p>
  if (props.session.state === 'missing') return <p className="section-hint">Folder missing</p>
  if (props.session.state === 'denied') return <p className="section-hint">No access</p>
  if (props.session.state === 'not_directory') return <p className="section-hint">Not a folder</p>
  if (props.session.state === 'error') return <p className="section-hint">Folder unavailable</p>
  return (
    <TreeList
      parent=""
      hidden={props.hidden}
      listings={props.listings}
      expanded={props.expanded}
      selectedPath={props.selectedPath}
      onToggle={props.onToggle}
      onOpen={props.onOpen}
      onDrop={props.onDrop}
    />
  )
}

const STATUS_WORD: Record<string, string> = { backlog: 'Backlog', in_progress: 'In progress', review: 'Review', done: 'Done' }

function SearchList(props: {
  result: SearchResult | null
  searching: boolean
  selectedPath: string | null
  onOpen: (entry: TreeEntry) => void
}) {
  if (props.searching && !props.result) return <p className="section-hint">Searching…</p>
  if (!props.result) return <p className="section-hint">Searching…</p>
  if (!props.result.ok) return <p className="section-hint">{props.result.message ?? 'Search failed'}</p>
  if (props.result.matches.length === 0) return <p className="section-hint">No matching pages</p>
  return (
    <>
      <ul className="tree">
        {props.result.matches.map((match) => (
          <li key={match.relativePath}>
            <div className="tree-row">
              <span className="chevron-spacer" />
              <button
                type="button"
                className="tree-button"
                aria-current={props.selectedPath === match.relativePath ? 'page' : undefined}
                onClick={() => props.onOpen(match)}
              >
                {match.kind === 'directory' ? <FolderIcon /> : match.kind === 'note' ? <NoteIcon /> : <FileIcon />}
                <span className="search-hit">
                  <span className="tree-label" title={match.relativePath}>{match.title ?? entryPathLabel(match.relativePath, match.kind)}</span>
                  {match.snippet ? <span className="search-snippet">{match.snippet}</span> : <span className="search-snippet">{entryPathLabel(match.relativePath, match.kind)}</span>}
                </span>
              </button>
            </div>
          </li>
        ))}
      </ul>
      {props.result.truncated ? <p className="section-hint">Showing the first 100 matches</p> : null}
    </>
  )
}

export function HelperNav(props: { ready: boolean; selectedId: string | null; onOpen: (helperId: string) => void }) {
  const workspace = useWorkspaceActions()
  const activity = useActivity()
  const [creating, setCreating] = useState(false)
  const helpers = workspace.snapshot?.helpers ?? []
  // Only a state worth a look gets a word; a profile with nothing going on is just its name.
  const busyCard = (id: string) => activity.snapshot.cards.find((card) => card.helperId === id && card.tone !== 'idle')
  return (
    <>
      <div className="section-row">
        <h2 className="section-label">Profiles <InfoTip text="A profile is the name an app works under in Karto, and the folders it may read" /></h2>
        <button
          type="button"
          className="icon-button"
          data-testid="new-helper"
          aria-label="New agent"
          disabled={!props.ready}
          onClick={() => setCreating(true)}
        >
          <PlusIcon />
        </button>
      </div>
      {helpers.length === 0 ? (
        <p className="helper-empty">None yet. Connect an app and Karto makes one</p>
      ) : helpers.map((helper) => {
        const card = busyCard(helper.id)
        return (
        <button
          key={helper.id}
          type="button"
          className="nav-button helper-button"
          data-testid="nav-helper"
          data-helper-name={helper.name}
          aria-current={props.selectedId === helper.id ? 'page' : undefined}
          onClick={() => props.onOpen(helper.id)}
        >
          <span className="tree-label">{helper.name}</span>
          {card ? <span className={`pill helper-state pill-${pillTone(card.tone)}`} data-testid="helper-status">{card.label}</span> : null}
        </button>
        )
      })}
      {creating ? (
        <HelperForm
          title="New agent"
          testId="new-helper-dialog"
          initial={helperInput()}
          roles
          projects={workspace.snapshot?.projects ?? []}
          busy={workspace.busy}
          onClose={() => setCreating(false)}
          onSubmit={async (input) => {
            if (!window.flow) return 'Karto is not ready'
            const result = await workspace.run(() => window.flow!.createHelper(input))
            if (!result) return 'The agent could not be saved'
            if (!result.ok) return result.message ?? 'The agent could not be saved'
            setCreating(false)
            if (result.createdHelperId) props.onOpen(result.createdHelperId)
            return null
          }}
        />
      ) : null}
    </>
  )
}
