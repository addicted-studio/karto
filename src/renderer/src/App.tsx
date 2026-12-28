import type { ProjectsFilesResult } from '../../shared/ipc'
import { onNavigate } from './shell/navigate'
import { useEffect, useRef, useState } from 'react'
import { mapPath, placed, sameList, type PlaceTarget, type SidebarDrop, type SidebarRow } from '../../shared/place'
import type { DirectoryResult, NoteResult, MenuAction, RecentNotesResult, SearchResult, TreeEntry, VaultChoiceAction, VaultOpenResult, VaultPrompt, VaultSession } from '../../shared/ipc'
import type { MutationResult, WorkspaceSnapshot } from '../../shared/workspace'
import { ActivityPanel } from './agents/ActivityPanel'
import { ActivityProvider, useActivity } from './agents/activity-context'
import { Tour, tourSeen } from './shell/Tour'
import { Sidebar } from './shell/Sidebar'
import { NewNoteDialog } from './shell/NewNoteDialog'
import { CaptureBox } from './capture/CaptureBox'
import { MainView } from './shell/MainView'
import { TaskDetail } from './tasks/TaskDetail'
import { AboutDialog } from './shell/AboutDialog'
import { ClosePromptDialog } from './shell/ClosePrompt'
import { RULES_FILE } from '../../shared/agent-rules'
import { setupProgress, setupSteps, type SetupStep } from '../../domain/onboarding'
import type { Selection } from './shell/selection'
import { activateTab, activeTab, canTravel, closeTab, currentSelection, dropMissing, entryOf, movedPaths, newTabs, noteView, openHere, openTab, parseTabs, placeTab, reopenTab, restoredTabs, serializeTabs, stepTab, tabAt, tabPaths, travelTab } from '../../domain/tabs'
import { withRecent } from '../../domain/quick-switch'
import { isPdfPath, isPdfTarget, parsePdfTarget } from '../../domain/pdf-link'
import { selectionPath } from '../../shared/selection'
import { opensBehind, watchOpenIntent } from './shell/open-intent'
import { readView, restoreView } from './shell/screen-view'
import { everythingWritten, followMove, writeEverything } from './shell/unsaved'
import { QuickSwitcher } from './shell/QuickSwitcher'
import { TabStrip } from './shell/TabStrip'
import { recentKey, selectionLabel } from './shell/tab-label'
import { useTabs } from './shell/use-tabs'
import type { ClosePrompt } from '../../shared/ipc'
import { ALL_BOARD_ID } from '../../shared/tasks'
import { WorkspaceProvider } from './tasks/context'
import { findPage, type PageNode } from '../../domain/pages'
import type { PageView } from './editor/NoteScreen'

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

export function App() {
  const [bridgeMissing, setBridgeMissing] = useState(false)
  const [session, setSession] = useState<VaultSession | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The tabs, each with its own Back and Forward. What is in front changes only after what is typed is written.
  const { tabs, latest: tabsRef, go, adjust, replace: replaceTabs, stuck, clearStuck } = useTabs()
  const selection = currentSelection(tabs)
  const historyAt = canTravel(tabs)
  /** The folder whose tabs are on the screen: until they are read back, nothing is written over them. */
  const tabsFor = useRef<string | null>(null)
  const [switcher, setSwitcher] = useState(false)
  const switcherFrom = useRef<HTMLElement | null>(null)
  const [recentOpened, setRecentOpened] = useState<string[]>([])
  /** Asks for the open note once more, when its file was only now made. */
  const [readAgain, setReadAgain] = useState(0)
  const [workspace, setWorkspace] = useState<WorkspaceSnapshot | null>(null)
  const [prompt, setPrompt] = useState<VaultPrompt | null>(null)
  const [choiceError, setChoiceError] = useState<string | null>(null)
  const [folderNote, setFolderNote] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [searchResult, setSearchResult] = useState<SearchResult | null>(null)
  const [searching, setSearching] = useState(false)
  const [listings, setListings] = useState<Record<string, DirectoryResult>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [recent, setRecent] = useState<RecentNotesResult | null>(null)
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([])
  /** Counts vault change events, so screens that read through the index can refetch. */
  const [vaultTick, setVaultTick] = useState(0)
  /** Getting started: what is true about agents and meetings, refreshed with the vault. */
  const [setupFacts, setSetupFacts] = useState({ known: false, agentConnected: false, rulesWritten: false, meetingsLinked: false })
  const [note, setNote] = useState<NoteResult | null>(null)
  const [incoming, setIncoming] = useState<NoteResult | null>(null)
  const [aboutOpen, setAboutOpen] = useState(false)
  const [closePrompt, setClosePrompt] = useState<ClosePrompt | null>(null)
  /** A task opened from a board, inbox, or Review: shown in the side panel while the list stays. */
  const [newNote, setNewNote] = useState<{ folder: string } | null>(null)
  const [capturing, setCapturing] = useState(false)
  useEffect(() => onNavigate((at) => void show(at)), [])
  useEffect(() => watchOpenIntent(), [])
  useEffect(() => {
    if (freshPage && !(selection.kind === 'note' && selection.relativePath === freshPage)) setFreshPage(null)
  }, [selection])
  // The right column (pocket, This Mac, agent activity) can be put away; the choice is kept on this Mac.
  const [sideHidden, setSideHidden] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('flow.side-hidden') === '1'
    } catch {
      return false
    }
  })
  const toggleSide = (): void => {
    setSideHidden((hidden) => {
      try {
        window.localStorage.setItem('flow.side-hidden', hidden ? '0' : '1')
      } catch {
        // The panel still hides for this run.
      }
      return !hidden
    })
  }
  const setup: SetupStep[] = setupSteps({
    folderReady: session?.state === 'ready',
    // The rules are a step of their own, not the notes someone brought.
    noteCount: recent?.notes.filter((item) => item.relativePath !== RULES_FILE).length ?? 0,
    taskCount: workspace?.tasks.length ?? 0,
    agentConnected: setupFacts.agentConnected,
    rulesWritten: setupFacts.rulesWritten,
  })
  const setupComplete = setupProgress(setup).complete
  // Connecting an app comes first. The tour comes up by itself once, when the last step of Getting started is done.
  const [touring, setTouring] = useState(false)
  const settingUp = useRef(false)
  const setupKnown = session?.state === 'ready' && !session.onboardingDone && recent !== null && workspace !== null && setupFacts.known
  useEffect(() => {
    if (setupKnown && setupComplete && settingUp.current && !tourSeen()) setTouring(true)
    settingUp.current = setupKnown && !setupComplete
  }, [setupKnown, setupComplete])
  const [projectsFiles, setProjectsFiles] = useState<ProjectsFilesResult>({ ok: false, files: {}, rights: {} })
  const refreshProjects = async (): Promise<void> => {
    const expected = vaultPathRef.current
    const result = await window.flow?.projectsFiles()
    if (result && vaultPathRef.current === expected) setProjectsFiles(result)
  }
  /** The last row moved to another folder, while Undo is offered. */
  const [moved, setMoved] = useState<{ where: string; item: string; page: boolean; back: string } | null>(null)
  const movingRef = useRef(false)
  useEffect(() => {
    if (!moved) return
    const timer = setTimeout(() => setMoved(null), 10_000)
    return () => clearTimeout(timer)
  }, [moved])
  /** A page just made: its title is selected when it opens. */
  const [freshPage, setFreshPage] = useState<string | null>(null)
  const [peek, setPeek] = useState<{ taskId: string; origin: 'board' | 'inbox' | 'reviews'; boardId: string | null } | null>(null)
  const draftRef = useRef<string | null>(null)
  const wantNewTask = useRef(false)
  const noteDirtyRef = useRef(false)
  /** The revision Karto itself last read or saved, so the watcher's echo of Karto's own write is not a conflict. */
  const noteRevisionRef = useRef<string | null>(null)
  const vaultPathRef = useRef<string | null>(null)
  const selectionRef = useRef(selection)
  vaultPathRef.current = session?.path ?? null
  selectionRef.current = selection

  /** Opens a screen in this tab, or in one behind it when the click asked for that. */
  function show(at: Selection, behind = opensBehind()): Promise<boolean> {
    return go((state) => (behind ? openTab(state, at, false) : openHere(state, at)))
  }

  // The theme: an explicit choice applies as it is; System follows the Mac, and main keeps Electron's
  // native theme in step so dialogs and menus match.
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const choice = session?.theme ?? 'system'
    const apply = (): void => {
      document.documentElement.dataset.theme = choice === 'system' ? (media.matches ? 'dark' : 'light') : choice
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [session?.theme])

  // Main's requests: the ⌥Space shortcut opens the capture box, a clicked reminder opens Today.
  useEffect(() => {
    const flow = window.flow
    if (!flow?.onCaptureRequest || !flow.onShowToday) return
    const stopCapture = flow.onCaptureRequest(() => setCapturing(true))
    const stopToday = flow.onShowToday(() => void show({ kind: 'home' }))
    return () => {
      stopCapture()
      stopToday()
    }
  }, [])

  useEffect(() => {
    const flow = window.flow
    if (!flow) {
      setBridgeMissing(true)
      return
    }
    let cancelled = false
    flow.getSession().then((next) => {
      if (!cancelled) setSession(next)
    }).catch((error: unknown) => {
      if (!cancelled) setBanner(error instanceof Error ? error.message : 'Karto could not read local settings')
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    setPeek(null)
  }, [selection.kind, selection.kind === 'board' ? selection.boardId : '', selection.kind === 'note' ? selection.relativePath : '', tabs.active])

  useEffect(() => {
    if (!peek) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      setPeek(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peek])

  // The place in the page, put back when a tab or a step in its history comes to the front.
  const front = activeTab(tabs)
  useEffect(() => {
    const { at, scroll, view } = entryOf(activeTab(tabsRef.current))
    if (scroll === 0 && at.kind === 'note' && at.heading) return
    return restoreView(scroll, view)
  }, [front.id, front.index, selection.kind, selectionPath(selection)])

  // The last opened, for Go to…; kept on this Mac by folder.
  useEffect(() => {
    const key = recentKey(selection)
    const vault = session?.state === 'ready' ? session.path : null
    if (!key || !vault || tabsFor.current !== vault) return
    setRecentOpened((current) => keepRecent(vault, withRecent(current, key)))
  }, [selection, session?.path, session?.state])

  // The tabs are kept on this Mac by folder, not in the folder: another computer has its own.
  useEffect(() => {
    const vault = session?.path ?? null
    if (!vault || tabsFor.current !== vault) return
    const timer = setTimeout(() => keepTabs(vault), 250)
    return () => clearTimeout(timer)
  }, [tabs, session?.path])
  useEffect(() => {
    // Leaving: the last scroll goes along.
    const onLeave = (): void => { if (tabsFor.current !== null) keepTabs(tabsFor.current) }
    window.addEventListener('pagehide', onLeave)
    window.addEventListener('blur', onLeave)
    return () => {
      window.removeEventListener('pagehide', onLeave)
      window.removeEventListener('blur', onLeave)
    }
  }, [])
  function keepTabs(vault: string): void {
    const { scroll, view } = readView()
    writeLocal(TABS_KEY, vault, JSON.parse(serializeTabs(noteView(tabsRef.current, scroll, view))))
  }

  useEffect(() => {
    if (!stuck) return
    const timer = setInterval(clearStuck, 400)
    return () => clearInterval(timer)
  }, [stuck])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // In the text ⌘[ and ⌘] still move lines in and out: the editor takes them first.
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
      if (event.key === '[') { event.preventDefault(); travel(-1) }
      else if (event.key === ']') { event.preventDefault(); travel(1) }
    }
    // The side buttons of a mouse: 3 is Back, 4 is Forward.
    const onMouse = (event: MouseEvent): void => {
      if (event.button === 3) { event.preventDefault(); travel(-1) }
      else if (event.button === 4) { event.preventDefault(); travel(1) }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mouseup', onMouse)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mouseup', onMouse)
    }
  })

  useEffect(() => {
    if (!session) return
    setExpanded(new Set())
    setListings({})
    const fresh = newTabs()
    tabsFor.current = null
    replaceTabs(fresh)
    setSwitcher(false)
    const vault = session.state === 'ready' ? session.path : null
    setRecentOpened(vault ? readRecent(vault) : [])
    if (vault) {
      const saved = parseTabs(JSON.stringify(readLocal(TABS_KEY, vault) ?? null))
      const back = async (): Promise<void> => {
        const there = saved && window.flow ? await window.flow.existingPaths(tabPaths(saved)) : null
        if (vaultPathRef.current !== vault) return
        // Something opened while the folder was looked through stays.
        if (saved && tabsRef.current === fresh) replaceTabs(restoredTabs(saved, goneFrom(there)))
        tabsFor.current = vault
      }
      void back().catch(() => { if (vaultPathRef.current === vault) tabsFor.current = vault })
    }
    setNote(null)
    setIncoming(null)
    draftRef.current = null
    noteDirtyRef.current = false
    setQuery('')
    setWorkspace(null)
    setRecent(null)
    if (session.state === 'ready' && session.name) document.title = `Karto — ${session.name}`
    else if (session.state === 'missing') document.title = 'Karto — folder missing'
    else if (session.state === 'denied') document.title = 'Karto — no access'
    else document.title = 'Karto'
  }, [session?.path, session?.state, session?.settingsReadable])

  useEffect(() => {
    if (!session || session.state !== 'ready' || !window.flow) return
    let cancelled = false
    window.flow.listDirectory('').then((result) => {
      if (!cancelled) setListings((current) => ({ ...current, '': result }))
    }).catch(() => {
      if (!cancelled) {
        setListings((current) => ({
          ...current,
          '': { ok: false, relativePath: '', entries: [], code: 'error', message: 'The folder could not be listed' },
        }))
      }
    })
    window.flow.recentNotes().then((result) => {
      if (!cancelled) setRecent(result)
    }).catch(() => {
      if (!cancelled) setRecent({ ok: false, notes: [], truncated: false, code: 'error', message: 'Notes could not be listed' })
    })
    window.flow.listTags().then((result) => {
      if (!cancelled && result.ok) setTags(result.tags)
    }).catch(() => undefined)
    void Promise.all([window.flow.agentsSnapshot(), window.flow.meetingsSnapshot()]).then(([agents, meetings]) => {
      if (cancelled) return
      setSetupFacts({
        known: true,
        // Done when an app has really called, not when Karto wrote its settings.
        agentConnected: agents.cards.some((card) => card.state === 'verified'),
        rulesWritten: agents.rules !== null,
        meetingsLinked: meetings.links.length > 0,
      })
    }).catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [session?.path, session?.state])

  useEffect(() => {
    if (!session || session.state !== 'ready' || !window.flow) return
    let cancelled = false
    window.flow.getWorkspace().then((result) => {
      if (!cancelled && result.workspace) setWorkspace(result.workspace)
    }).catch((error: unknown) => {
      if (!cancelled) setBanner(error instanceof Error ? error.message : 'Karto could not read tasks')
    })
    return () => {
      cancelled = true
    }
  }, [session?.path, session?.state])

  // An app that calls for the first time ticks its step while the person is looking at it.
  useEffect(() => {
    const flow = window.flow
    if (!flow || session?.state !== 'ready') return
    return flow.onRunsChanged(() => void flow.agentsSnapshot().then((agents) => setSetupFacts((current) => ({ ...current, agentConnected: agents.cards.some((card) => card.state === 'verified'), rulesWritten: agents.rules !== null }))).catch(() => undefined))
  }, [session?.path, session?.state])

  // The projects' files: again after the folder or the list of projects changed.
  const projectsKey = JSON.stringify(workspace?.projects.map((item) => [item.id, item.name, item.folders ?? []]) ?? [])
  useEffect(() => {
    if (session?.state === 'ready') void refreshProjects().catch(() => undefined)
    else setProjectsFiles({ ok: false, files: {}, rights: {} })
  }, [session?.path, session?.state, projectsKey, vaultTick])

  useEffect(() => {
    const trimmed = query.trim()
    if (!session || session.state !== 'ready' || trimmed.length === 0 || !window.flow) {
      setSearchResult(null)
      setSearching(false)
      return
    }
    setSearching(true)
    let cancelled = false
    const timer = setTimeout(() => {
      window.flow?.searchNames(trimmed).then((result) => {
        if (cancelled) return
        setSearchResult(result)
        setSearching(false)
      }).catch(() => {
        if (cancelled) return
        setSearchResult({ ok: false, query: trimmed, matches: [], truncated: false, code: 'error', message: 'Search failed' })
        setSearching(false)
      })
    }, 120)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, session?.path, session?.state])

  useEffect(() => {
    const flow = window.flow
    if (!flow?.onVaultChanged || !session || session.state !== 'ready') return
    return flow.onVaultChanged((event) => {
      const expected = vaultPathRef.current
      void flow.listDirectory('').then((listing) => {
        if (vaultPathRef.current === expected) setListings((current) => ({ ...current, '': listing }))
      })
      void flow.getWorkspace().then((result) => {
        if (vaultPathRef.current === expected && result.workspace) setWorkspace(result.workspace)
      })
      void flow.recentNotes().then((result) => {
        if (vaultPathRef.current === expected) setRecent(result)
      })
      void flow.listTags().then((result) => {
        if (vaultPathRef.current === expected && result.ok) setTags(result.tags)
      })
      setVaultTick((value) => value + 1)
      void Promise.all([flow.agentsSnapshot(), flow.meetingsSnapshot()]).then(([agents, meetings]) => {
        if (vaultPathRef.current !== expected) return
        setSetupFacts({
        known: true,
          // Done when an app has really called, not when Karto wrote its settings.
        agentConnected: agents.cards.some((card) => card.state === 'verified'),
        rulesWritten: agents.rules !== null,
          meetingsLinked: meetings.links.length > 0,
        })
      }).catch(() => undefined)
      void forgetMissing(event.relativePaths)
      const current = selectionRef.current
      if (current.kind !== 'note' || !event.relativePaths.includes(current.relativePath)) return
      void flow.readNote(current.relativePath).then((disk) => {
        if (vaultPathRef.current !== expected || !isOpenNote(current.relativePath)) return
        if (!disk.ok || disk.text === null) {
          setNote(disk)
          setIncoming(null)
          return
        }
        if (disk.revision && disk.revision.sha256 === noteRevisionRef.current) {
          // Karto's own save, echoed by the watcher; the user may already be typing again.
          setIncoming(null)
          return
        }
        if (!noteDirtyRef.current || disk.text === draftRef.current) {
          noteDirtyRef.current = false
          draftRef.current = null
          setIncoming(null)
          setNote(disk)
          return
        }
        setIncoming(disk)
      })
    })
  }, [session?.path, session?.state])

  // The note in front is read whenever it comes to the front; an answer for a note already left goes nowhere.
  const openNote = selection.kind === 'note' ? selection.relativePath : null
  useEffect(() => {
    if (openNote === null || !window.flow) {
      setNote(null)
      setIncoming(null)
      return
    }
    let cancelled = false
    const expected = vaultPathRef.current
    setNote((current) => (current?.relativePath === openNote ? current : null))
    setIncoming(null)
    void window.flow.readNote(openNote).then((result) => {
      if (cancelled || vaultPathRef.current !== expected || noteDirtyRef.current) return
      noteRevisionRef.current = result.revision?.sha256 ?? null
      setNote(result)
    }).catch(() => {
      if (!cancelled) setNote({ ok: false, relativePath: openNote, bytes: null, text: null, revision: null, code: 'error', message: 'This note could not be read' })
    })
    return () => { cancelled = true }
  }, [openNote, tabs.active, session?.path, readAgain])

  // The folder in front is listed, however it came there.
  const openFolder = selection.kind === 'folder' ? selection.relativePath : null
  useEffect(() => {
    if (openFolder === null || session?.state !== 'ready' || !window.flow || listings[openFolder]) return
    const expected = vaultPathRef.current
    void window.flow.listDirectory(openFolder).then((result) => {
      if (vaultPathRef.current === expected) setListings((current) => ({ ...current, [openFolder]: result }))
    }).catch(() => undefined)
  }, [openFolder, session?.path, session?.state])

  function isOpenNote(path: string): boolean {
    const at = currentSelection(tabsRef.current)
    return at.kind === 'note' && at.relativePath === path
  }

  /** Files that went away are taken out of the tabs behind. Asked twice: a sync may put a file back in a moment. */
  async function forgetMissing(changed: readonly string[]): Promise<void> {
    const flow = window.flow
    const expected = vaultPathRef.current
    if (!flow || tabsFor.current !== expected) return
    const touched = (path: string): boolean => changed.some((item) => item === path || path.startsWith(`${item}/`))
    const ask = async (): Promise<string[]> => {
      const paths = tabPaths(tabsRef.current).filter(touched)
      if (paths.length === 0) return []
      const there = await flow.existingPaths(paths)
      return there ? paths.filter((path) => !there.includes(path)) : []
    }
    if ((await ask()).length === 0) return
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const gone = new Set(await ask())
    if (gone.size === 0 || vaultPathRef.current !== expected) return
    adjust((state) => dropMissing(state, (at) => gone.has(selectionPath(at) ?? '')))
  }

  function openSwitcher(): void {
    if (session?.state !== 'ready') return
    if (!switcher) switcherFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setSwitcher(true)
  }

  function closeSwitcher(): void {
    setSwitcher(false)
    const back = switcherFrom.current
    if (back?.isConnected) requestAnimationFrame(() => back.focus())
  }

  /** Closes a tab. The last one is the window: main asks there what it always asks. */
  function closeOne(id: string): void {
    if (tabsRef.current.tabs.length > 1) void go((state) => closeTab(state, id))
    else window.flow?.closeWindow()
  }

  const onMenuRef = useRef<(action: MenuAction) => void>(() => undefined)
  onMenuRef.current = (action) => {
    const flow = window.flow
    if (!flow) return
    const number = /^tab-(\d)$/.exec(action)
    if (number) { void go((state) => tabAt(state, Number(number[1]))); return }
    switch (action) {
      case 'open-folder': void openAnother(() => flow.chooseVault()); return
      case 'settings': void show({ kind: 'settings' }, false); return
      case 'find': {
        if (window.dispatchEvent(new Event('flow-find', { cancelable: true }))) document.getElementById('flow-search')?.focus()
        return
      }
      case 'about': setAboutOpen(true); return
      case 'new-task':
        wantNewTask.current = true
        void show({ kind: 'board', boardId: ALL_BOARD_ID }, false)
        return
      case 'go-to':
        if (switcher) closeSwitcher()
        else openSwitcher()
        return
      case 'new-tab':
        if (session?.state !== 'ready') return
        void go((state) => openTab(state, { kind: 'home' }, true)).then((opened) => { if (opened) openSwitcher() })
        return
      case 'close-tab':
        if (switcher) closeSwitcher()
        else closeOne(tabsRef.current.active)
        return
      case 'reopen-tab': void go(reopenTab); return
      case 'next-tab': void go((state) => stepTab(state, 1)); return
      case 'previous-tab': void go((state) => stepTab(state, -1)); return
    }
  }
  useEffect(() => window.flow?.onMenu?.((action) => onMenuRef.current(action)), [])

  useEffect(() => {
    if (!wantNewTask.current || selection.kind !== 'board') return
    wantNewTask.current = false
    window.dispatchEvent(new Event('flow-new-task'))
  }, [selection])

  useEffect(() => {
    const flow = window.flow
    if (!flow?.onClosePrompt) return
    return flow.onClosePrompt((prompt) => setClosePrompt(prompt))
  }, [])

  useEffect(() => {
    const flow = window.flow
    if (!flow?.onSessionChanged) return
    return flow.onSessionChanged(() => {
      void flow.getSession().then(setSession).catch(() => undefined)
    })
  }, [])

  useEffect(() => {
    const onFocus = (): void => {
      const flow = window.flow
      const current = selectionRef.current
      if (!flow || current.kind !== 'note' || noteDirtyRef.current) return
      void flow.readNote(current.relativePath).then((disk) => {
        if (isOpenNote(current.relativePath) && !noteDirtyRef.current) setNote(disk)
      })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  function applyOpen(result: VaultOpenResult): void {
    setSession(result.session)
    setPrompt(result.prompt)
    setChoiceError(result.prompt ? result.error : null)
    if (result.error && !result.prompt) setBanner(result.error)
    if (result.notice) setFolderNote(result.notice)
    else if (!result.prompt) setFolderNote(null)
  }

  async function runOpen(action: () => Promise<VaultOpenResult>): Promise<void> {
    setBusy(true)
    setBanner(null)
    try {
      applyOpen(await action())
    } catch (error) {
      setBanner(error instanceof Error ? error.message : 'Karto could not update the saved folder')
    } finally {
      setBusy(false)
    }
  }

  /** Another folder: what is typed is written to this one first. */
  async function openAnother(action: () => Promise<VaultOpenResult>): Promise<void> {
    if (await writeEverything()) await runOpen(action)
    else setBanner('Some changes are not saved yet. Karto keeps this folder open so they are not lost')
  }

  async function runSession(action: () => Promise<VaultSession>): Promise<void> {
    setBusy(true)
    setBanner(null)
    setPrompt(null)
    setChoiceError(null)
    setFolderNote(null)
    try {
      setSession(await action())
    } catch (error) {
      setBanner(error instanceof Error ? error.message : 'Karto could not update the saved folder')
    } finally {
      setBusy(false)
    }
  }

  async function refreshWorkspace(): Promise<void> {
    if (!window.flow) return
    const expected = vaultPathRef.current
    const result = await window.flow.getWorkspace()
    if (vaultPathRef.current === expected && result.workspace) setWorkspace(result.workspace)
  }

  async function runWorkspace(action: () => Promise<MutationResult>): Promise<MutationResult | null> {
    if (!window.flow) return null
    const expected = vaultPathRef.current
    setBusy(true)
    try {
      const result = await action()
      if (vaultPathRef.current !== expected) return result
      if (result.workspace) setWorkspace(result.workspace)
      if (result.ok) {
        const listing = await window.flow.listDirectory('')
        if (vaultPathRef.current !== expected) return result
        setListings((current) => ({ ...current, '': listing }))
      }
      return result
    } catch (error) {
      if (vaultPathRef.current === expected) {
        setBanner(error instanceof Error ? error.message : 'Karto could not save that change')
      }
      return null
    } finally {
      setBusy(false)
    }
  }

  /** A `[[wiki link]]`: find the note, offer to create it when there is none, then open it at its heading. */
  async function openLink(target: string, fromPath: string): Promise<void> {
    if (!window.flow) return
    const behind = opensBehind()
    if (/\.canvas$/i.test((target.split('|')[0] ?? '').split('#')[0]!.trim())) {
      const found = await window.flow.resolveCanvasLink(target, fromPath)
      if (found.relativePath) void show({ kind: 'canvas', relativePath: found.relativePath }, behind)
      else setBanner(`There is no canvas “${target}”`)
      return
    }
    let link = await window.flow.resolveNoteLink(target, fromPath, false)
    if (link.relativePath && isPdfTarget(target)) {
      // A PDF is never made out of a link: one that is not there is said to be missing.
      if (link.status === 'found' && isPdfPath(link.relativePath)) void show({ kind: 'pdf', relativePath: link.relativePath, page: parsePdfTarget(target).page }, behind)
      else setBanner(`There is no PDF “${target.split('#')[0]}”`)
      return
    }
    if (link.status === 'missing' && link.relativePath) {
      if (!window.confirm(`There is no note “${link.relativePath}”. Create it?`)) return
      link = await window.flow.resolveNoteLink(target, fromPath, true)
    }
    if ((link.status !== 'found' && link.status !== 'created') || !link.relativePath) {
      setBanner(link.message ?? 'That note could not be opened')
      return
    }
    await openEntry({ name: link.relativePath.split('/').pop() ?? link.relativePath, relativePath: link.relativePath, kind: 'note' }, true, link.heading, behind)
  }

  /** One step back (-1) or forward (1) through the screens opened in this tab. */
  function travel(step: -1 | 1): void {
    void go((state) => travelTab(state, step))
  }

  async function openEntry(entry: TreeEntry, forceNote = false, heading: string | null = null, behind = opensBehind()): Promise<void> {
    const expected = vaultPathRef.current
    if (!window.flow) return
    const relativePath = entry.relativePath
    if (entry.kind === 'directory') {
      if (!behind) setExpanded((current) => new Set([...current, relativePath]))
      // A folder with a Base of the same name beside it opens as that Base: its board, calendar or table.
      const parent = relativePath.split('/').slice(0, -1).join('/')
      const basePath = `${relativePath}.base`
      // Read afresh: the Base may have been made a moment ago from this folder's Board, Calendar or Table.
      const parentListing = await window.flow.listDirectory(parent)
      if (vaultPathRef.current !== expected) return
      const hasBase = parentListing.ok && parentListing.entries.some((item) => item.relativePath === basePath)
      await show(hasBase ? { kind: 'base', relativePath: basePath } : { kind: 'folder', relativePath }, behind)
      return
    }
    if (/\.(base|canvas|pdf)$/i.test(relativePath)) {
      const kind = relativePath.toLowerCase().split('.').pop() as 'base' | 'canvas' | 'pdf'
      await show({ kind, relativePath }, behind)
      return
    }
    const task = !forceNote ? workspace?.tasks.find((item) => item.path === relativePath) : undefined
    if (task) {
      await show({ kind: 'task', taskId: task.id, boardId: null, origin: 'file' }, behind)
      return
    }
    const again = !behind && isOpenNote(relativePath)
    await show({ kind: 'note', relativePath, heading }, behind)
    if (again) setReadAgain((value) => value + 1)
  }

  /** A page from the tree, the crumbs or the list under a page: a folder without its note opens as a blank page. */
  function openPage(page: PageNode): void {
    void openEntry({ name: page.notePath.split('/').pop() ?? page.notePath, relativePath: page.notePath, kind: 'note' }, true)
  }

  /** A new page inside `parent` (the project's own page when null), opened with its title ready to type over. */
  async function addPage(projectId: string, parent: string | null, name?: string): Promise<void> {
    const flow = window.flow
    if (!flow) return
    await writeEverything()
    const result = await flow.createPage({ projectId, parent, name: name ?? null })
    if (!result.ok || !result.relativePath) {
      setBanner(result.message ?? 'The page could not be made')
      return
    }
    await refreshProjects()
    // Selection and the fresh mark change together, so the title is selected once the page is read.
    const opening = openEntry({ name: result.relativePath.split('/').pop() ?? result.relativePath, relativePath: result.relativePath, kind: 'note' }, true)
    setFreshPage(result.relativePath)
    await opening
  }

  /** The first words of a folder that is a page: its note is made, empty, and opened. */
  async function startPage(page: PageNode): Promise<void> {
    const flow = window.flow
    if (!flow) return
    const made = await flow.resolveNoteLink(page.folderPath, '', true)
    if ((made.status !== 'created' && made.status !== 'found') || !made.relativePath) {
      setBanner(made.message ?? 'The page could not be started')
      return
    }
    await refreshProjects()
    await openEntry({ name: made.relativePath.split('/').pop() ?? made.relativePath, relativePath: made.relativePath, kind: 'note' }, true)
  }

  function pageFor(path: string): PageView | null {
    const found = findPage(projectsFiles.pages ?? {}, path)
    if (!found) return null
    return {
      trail: found.trail,
      onOpen: openPage,
      onAdd: (name) => addPage(found.projectId, found.trail[found.trail.length - 1]!.notePath, name),
      onStart: () => startPage(found.trail[found.trail.length - 1]!),
      fresh: freshPage === path,
    }
  }

  /* A dragged row stays where it was dropped at once; what Karto then reads from the folder has the last word. */

  async function placeProject(id: string, at: PlaceTarget): Promise<void> {
    setWorkspace((current) => (current ? { ...current, projects: placed(current.projects, (item) => item.id, id, at) } : current))
    const result = await runWorkspace(() => window.flow!.placeProject({ id, ...at }))
    if (result?.ok) return
    if (result) setBanner(result.message ?? 'The order could not be saved')
    await refreshWorkspace()
  }

  async function placePage(projectId: string, parent: string, page: string, at: PlaceTarget): Promise<void> {
    const flow = window.flow
    if (!flow) return
    const arrange = (node: PageNode): PageNode => ({ ...node, children: node.notePath === parent ? placed(node.children, (child) => child.notePath, page, at) : node.children.map(arrange) })
    setProjectsFiles((current) => {
      const root = current.pages?.[projectId]
      return root ? { ...current, pages: { ...current.pages, [projectId]: arrange(root) } } : current
    })
    try {
      // The order is written in the parent's note, which may be open with words not saved yet.
      await writeEverything()
      const result = await flow.placePage({ projectId, parent, page, ...at })
      if (!result.ok) setBanner(result.message ?? 'The order could not be saved')
    } catch {
      setBanner('The order could not be saved')
    }
    await refreshProjects()
  }

  async function placeEntry(parent: string, name: string, at: PlaceTarget): Promise<void> {
    const flow = window.flow
    const before = listings[parent]
    if (!flow || !before) return
    const expected = vaultPathRef.current
    setListings((current) => ({ ...current, [parent]: { ...before, entries: placed((current[parent] ?? before).entries, (entry) => entry.name, name, at) } }))
    const result = await flow.placeEntry({ parent, name, ...at }).catch(() => null)
    if (vaultPathRef.current !== expected) return
    if (result?.ok) {
      setListings((current) => ({ ...current, [parent]: result }))
      return
    }
    setBanner(result?.message ?? 'The order could not be saved')
    setListings((current) => ({ ...current, [parent]: before }))
  }

  async function dropRow(row: SidebarRow, drop: SidebarDrop): Promise<void> {
    const { list, at } = drop
    if (list.kind === 'projects') {
      if (at) await placeProject(row.id, at)
      return
    }
    if (sameList(row.list, list)) {
      if (!at) return
      if (list.kind === 'pages') await placePage(list.projectId, list.parent, row.id, at)
      else await placeEntry(list.folder, row.id, at)
      return
    }
    const path = await moveItem(row.path, row.kind === 'page', list.folder, list.kind === 'pages')
    if (!path || !at) return
    if (list.kind === 'pages') await placePage(list.projectId, list.parent, /\.md$/i.test(path) ? path : `${path}.md`, at)
    else await placeEntry(list.folder, path.split('/').pop()!, at)
  }

  /** Moves a row into another folder, then follows it: what is open, what is unfolded. Answers where it is now. */
  async function moveItem(item: string, page: boolean, folder: string, intoPage: boolean, undoing = false): Promise<string | null> {
    const flow = window.flow
    if (!flow || movingRef.current) return null
    movingRef.current = true
    const expected = vaultPathRef.current
    setBanner(null)
    setMoved(null)
    try {
      // Words not saved yet are written before the file leaves its place.
      await writeEverything()
      const result = await flow.moveItem({ item, page, folder, intoPage })
      if (vaultPathRef.current !== expected) return null
      if (result.message) setBanner(result.message)
      if (!result.ok) return null
      const mapped = (path: string): string => mapPath(result.moved, path)
      // Typed while the file was on its way: it goes to the new place too. Then the tabs follow.
      followMove(mapped)
      if (!everythingWritten()) await writeEverything()
      followPaths(result.moved)
      setExpanded((current) => new Set([...current].map(mapped)))
      const folders = [...new Set([...Object.keys(listings).map((path) => (path ? mapped(path) : path)), folder])]
      const [fresh] = await Promise.all([
        Promise.all(folders.map(async (path) => [path, await flow.listDirectory(path)] as const)),
        refreshProjects(),
        refreshWorkspace(),
      ])
      if (vaultPathRef.current !== expected) return null
      setListings(Object.fromEntries(fresh.filter(([, listing]) => listing.ok)))
      const path = result.moved[0]![1]
      const back = item.split('/').slice(0, -1).join('/')
      if (!undoing) setMoved({ where: Object.values(projectsFiles.pages ?? {}).find((root) => root.folderPath === folder)?.title ?? (folder.split('/').pop() || session?.name || 'the top'), item: folder ? `${folder}/${item.split('/').pop()}` : item.split('/').pop()!, page, back })
      return path
    } catch {
      setBanner('This could not be moved')
      return null
    } finally {
      movingRef.current = false
    }
  }

  /** Files have new paths: the open note, every tab with its history and the last opened follow them. */
  function followPaths(moved: ReadonlyArray<readonly [string, string]>): void {
    setNote((current) => (current ? { ...current, relativePath: mapPath(moved, current.relativePath) } : current))
    adjust((state) => movedPaths(state, moved))
    const vault = vaultPathRef.current
    if (vault) setRecentOpened((current) => keepRecent(vault, current.map((key) => mapPath(moved, key))))
  }

  /** A new name typed in Go to…: a note where Karto puts new ones, or the one that is there already. */
  async function createNamed(name: string): Promise<void> {
    const flow = window.flow
    const clean = name.replace(/[#|^[\]\\]/g, ' ').replace(/\s+/g, ' ').trim()
    if (!flow || clean.length === 0) return
    const at = selectionRef.current
    const made = await flow.resolveNoteLink(clean, at.kind === 'note' ? at.relativePath : '', true)
    if ((made.status !== 'created' && made.status !== 'found') || !made.relativePath) {
      setBanner(made.message ?? 'The note could not be made')
      return
    }
    await openEntry({ name: made.relativePath.split('/').pop()!, relativePath: made.relativePath, kind: 'note' }, true, null, false)
  }

  async function toggleDirectory(relativePath: string): Promise<void> {
    const expected = vaultPathRef.current
    const willOpen = !expanded.has(relativePath)
    setExpanded((current) => {
      const next = new Set(current)
      if (willOpen) next.add(relativePath)
      else next.delete(relativePath)
      return next
    })
    if (!willOpen || listings[relativePath] || !window.flow) return
    const result = await window.flow.listDirectory(relativePath)
    if (vaultPathRef.current !== expected) return
    setListings((current) => ({ ...current, [relativePath]: result }))
  }

  if (bridgeMissing) {
    return (
      <main className="bootstrap">
        <img src="karto-logo.svg" alt="karto" />
        <h1>Desktop bridge unavailable</h1>
        <p>Open Karto as the desktop app. This page has no folder access on its own</p>
      </main>
    )
  }

  if (!session) {
    return (
      <div className="app" data-ready="false">
        <aside data-region="sidebar" className="sidebar" />
        <main data-region="main" className="main">
          <p className="muted">{banner ?? 'Opening local settings…'}</p>
        </main>
        <aside data-region="activity" className="activity" />
      </div>
    )
  }

  const versions = window.flow?.versions ?? null
  const setupVisible = session.state === 'ready' && !session.onboardingDone && !setupComplete
  const welcome = session.state === 'none' && session.settingsReadable && selection.kind === 'home'
  return (
    <WorkspaceProvider value={{ snapshot: workspace, busy, run: runWorkspace, refresh: refreshWorkspace }}>
    <ActivityProvider enabled={session.state === 'ready'}>
    <div className={isMac ? 'app platform-mac' : 'app'} data-ready="true" data-welcome={welcome ? 'true' : undefined} data-peek={peek ? 'true' : 'false'} data-tabs={tabs.tabs.length > 1 ? 'true' : undefined} data-side={sideHidden && !peek ? 'hidden' : 'shown'}>
      {isMac ? <div className="titlebar-drag" aria-hidden="true" /> : null}
      <nav className="nav-history" aria-label="History">
        <button type="button" data-testid="nav-back" disabled={!historyAt.back} title="Back  ⌘[" aria-label="Back" onClick={() => travel(-1)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>
        </button>
        <button type="button" data-testid="nav-forward" disabled={!historyAt.forward} title="Forward  ⌘]" aria-label="Forward" onClick={() => travel(1)}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" /></svg>
        </button>
      </nav>
      {tabs.tabs.length > 1 ? (
        <TabStrip
          tabs={tabs.tabs.map((tab) => {
            const { at } = entryOf(tab)
            return { id: tab.id, label: selectionLabel(at, workspace), title: selectionPath(at) ?? selectionLabel(at, workspace) }
          })}
          active={tabs.active}
          onOpen={(id) => void go((state) => activateTab(state, id))}
          onClose={closeOne}
          onPlace={(id, at) => adjust((state) => placeTab(state, id, at))}
          onNew={() => onMenuRef.current('new-tab')}
        />
      ) : null}
      <Sidebar
        session={session}
        query={query}
        onQuery={setQuery}
        tags={tags}
        setup={setupVisible ? setupProgress(setup) : null}
        meetings={setupFacts.meetingsLinked}
        searchResult={searchResult}
        searching={searching}
        selection={selection}
        listings={listings}
        expanded={expanded}
        onHome={() => void show({ kind: 'home' })}
        projectFiles={projectsFiles.files}
        projectPages={projectsFiles.pages ?? {}}
        onOpenPage={openPage}
        onAddPage={(projectId, parent) => void addPage(projectId, parent)}
        onDropRow={(row, drop) => void dropRow(row, drop)}
        onAgents={() => void show({ kind: 'agents' })}
        onMeetings={() => void show({ kind: 'meetings' })}
        onGraph={() => void show({ kind: 'graph' })}
        onNewNote={() => setNewNote({ folder: selection.kind === 'folder' ? selection.relativePath : selection.kind === 'note' ? selection.relativePath.split('/').slice(0, -1).join('/') : '' })}
        onBoard={(boardId) => void show({ kind: 'board', boardId })}
        onSettings={() => void show({ kind: 'settings' })}
        onToggle={(relativePath) => void toggleDirectory(relativePath)}
        onOpen={(entry) => void openEntry(entry)}
        onTask={(taskId) => void show({ kind: 'task', taskId, boardId: null, origin: 'file' })}
        onHelper={(helperId) => void show({ kind: 'helper', helperId })}
      />
      {moved ? (
        <div className="moved-note" role="status" data-testid="moved-note">
          <span>Moved to {moved.where}</span>
          <button type="button" data-testid="moved-undo" onClick={() => void moveItem(moved.item, moved.page, moved.back, false, true)}>Undo</button>
        </div>
      ) : null}
      <main data-region="main" className="main">
        {banner ? <p className="banner" role="alert">{banner}</p> : null}
        {stuck ? (
          <div className="banner leave-banner" role="alert" data-testid="leave-blocked">
            <span>Your last changes here are not saved, so Karto stayed on this page</span>
            <button type="button" className="text-button" data-testid="leave-discard" onClick={stuck.again}>Discard and leave</button>
          </div>
        ) : null}
        <MainView
          session={session}
          versions={versions ? { app: versions.app, electron: versions.electron, node: versions.node } : null}
          selection={selection}
          folderNote={folderNote}
          prompt={prompt}
          choiceError={choiceError}
          recent={recent}
          listings={listings}
          note={note && note.relativePath === selectionPath(selection) ? note : null}
          incoming={incoming}
          busy={busy}
          pageFor={pageFor}
          tabId={tabs.active}
          onNote={(next) => {
            // The answer to a save of a note already left is not this note's.
            if (!isOpenNote(next.relativePath)) return
            noteDirtyRef.current = false
            draftRef.current = null
            noteRevisionRef.current = next.revision?.sha256 ?? null
            setIncoming(null)
            setNote(next)
          }}
          onDraft={(text) => {
            draftRef.current = text
            noteDirtyRef.current = text !== null
          }}
          onIncomingClear={() => setIncoming(null)}
          onRenamed={async (next, from) => {
            const flow = window.flow
            if (!next.ok || !flow) return
            // A renamed page keeps its place: the pages are read again first, then the page opens under its new name.
            const wasPage = findPage(projectsFiles.pages ?? {}, from) !== null
            const files = wasPage ? await flow.projectsFiles().catch(() => null) : null
            if (files) setProjectsFiles(files)
            const moved: Array<[string, string]> = [[from, next.relativePath]]
            // A page takes the folder of the pages inside it along.
            if (wasPage) moved.push([from.replace(/\.md$/i, ''), next.relativePath.replace(/\.md$/i, '')])
            followPaths(moved)
            if (isOpenNote(next.relativePath)) {
              noteDirtyRef.current = false
              draftRef.current = null
              noteRevisionRef.current = next.revision?.sha256 ?? null
              setIncoming(null)
              setNote(next)
            }
            setFreshPage(null)
            const parent = next.relativePath.includes('/') ? next.relativePath.slice(0, next.relativePath.lastIndexOf('/')) : ''
            for (const folder of new Set([parent, ''])) {
              void flow.listDirectory(folder).then((listing) => setListings((current) => ({ ...current, [folder]: listing }))).catch(() => undefined)
            }
          }}
          onStart={() => {
            if (!window.flow) return
            void openAnother(() => window.flow!.startVault())
          }}
          onChoose={() => {
            if (!window.flow) return
            void openAnother(() => window.flow!.chooseVault())
          }}
          onConfirm={(action: VaultChoiceAction) => {
            if (!window.flow) return
            void runOpen(() => window.flow!.confirmVault(action))
          }}
          onCancelChoice={() => {
            if (!window.flow) return
            void runOpen(() => window.flow!.cancelVaultPrompt())
          }}
          onForget={() => {
            if (!window.flow) return
            void runSession(() => window.flow!.forgetVault())
          }}
          onRetry={() => {
            if (!window.flow) return
            void runSession(() => window.flow!.retryVault())
          }}
          onOpenBoard={(boardId) => void show({ kind: 'board', boardId })}
          onOpenPath={(relativePath, kind, forceNote) => void openEntry({ name: relativePath.split('/').pop() ?? relativePath, relativePath, kind }, forceNote === true)}
          onOpenBase={(relativePath, view) => void show({ kind: 'base', relativePath, view: view ?? null })}
          onOpenLink={(target, fromPath) => void openLink(target, fromPath)}
          onTag={(tag) => setQuery(`#${tag}`)}
          vaultTick={vaultTick}
          setup={setupVisible ? setup : null}
          onSetupHide={() => void window.flow?.finishOnboarding().then(setSession).catch(() => undefined)}
          onGraph={(focus) => void show({ kind: 'graph', focus })}
          onReminders={(reminders) => void window.flow?.setReminders(reminders).then(setSession).catch(() => undefined)}
          onTheme={(theme) => void window.flow?.setTheme(theme).then(setSession).catch(() => undefined)}
          onTour={() => {
            if (sideHidden) toggleSide()
            setPeek(null)
            void show({ kind: 'home' }).then(() => setTouring(true))
          }}
          onShowSetup={() => void window.flow?.resetOnboarding().then((next) => {
            setSession(next)
            void show({ kind: 'home' })
          }).catch(() => undefined)}
          onOpenAgents={() => void show({ kind: 'agents' })}
          onOpenMeetings={() => void show({ kind: 'meetings' })}
          onRefreshHome={() => {
            void window.flow?.recentNotes().then(setRecent).catch(() => undefined)
            void window.flow?.listDirectory('').then((listing) => setListings((current) => ({ ...current, '': listing }))).catch(() => undefined)
          }}
          onOpenTask={(taskId, origin) => {
            if (origin.kind === 'file') {
              void show({ kind: 'task', taskId, boardId: null, origin: 'file' })
              return
            }
            if (opensBehind()) {
              void show({ kind: 'task', taskId, boardId: origin.kind === 'board' ? origin.boardId : null, origin: origin.kind }, true)
              return
            }
            setPeek({ taskId, origin: origin.kind, boardId: origin.kind === 'board' ? origin.boardId : null })
          }}
          peekTaskId={peek?.taskId ?? null}
          onInbox={() => void show({ kind: 'inbox' })}
          onReviews={() => void show({ kind: 'reviews' })}
          project={{
            files: projectsFiles.files,
            rights: projectsFiles.rights,
            listings,
            expanded,
            onToggle: (relativePath) => void toggleDirectory(relativePath),
            onOpen: (entry) => void openEntry(entry),
            onNewNote: (folder) => setNewNote({ folder }),
            onRight: async (projectId, right) => {
              const result = await window.flow?.setProjectRight(projectId, right)
              await refreshProjects()
              return result?.ok ? null : result?.message ?? 'That could not be saved'
            },
          }}
          onOpenMeeting={(sourceId, meetingId) => void show({ kind: 'meetings', sourceId, meetingId })}
        />
      </main>
      {switcher && session.path ? (
        <QuickSwitcher
          vaultPath={session.path}
          workspace={workspace}
          recent={recentOpened}
          current={recentKey(selection)}
          onOpen={(at, newTab) => {
            setSwitcher(false)
            void go((state) => (newTab ? openTab(state, at, true) : openHere(state, at)))
          }}
          onCreate={(name) => {
            setSwitcher(false)
            void createNamed(name)
          }}
          onClose={closeSwitcher}
        />
      ) : null}
      {capturing ? (
        <div className="dialog-backdrop" data-testid="capture-popup" onMouseDown={(event) => { if (event.target === event.currentTarget) setCapturing(false) }}>
          <div className="dialog capture-dialog" role="dialog" aria-label="Capture">
            <CaptureBox
              autoFocus
              context={(() => {
                // Opened over a board, the box files there: a project board fills the project, a personal board the area.
                const board = selection.kind === 'board' ? workspace?.boards.find((item) => item.id === selection.boardId) : undefined
                return { projectId: board?.kind === 'project' ? board.projectId : null, area: board?.kind === 'personal' ? 'personal' : board?.kind === 'work' ? 'work' : null }
              })()}
              onDismiss={() => setCapturing(false)}
              onCaptured={() => undefined}
              onOpenPath={(path) => { setCapturing(false); void openEntry({ name: path.split('/').pop() ?? path, relativePath: path, kind: 'note' }, true) }}
              onOpenTask={(taskId) => { setCapturing(false); setPeek({ taskId, boardId: null, origin: 'inbox' }) }}
            />
          </div>
        </div>
      ) : null}
      {newNote ? (
        <NewNoteDialog
          folder={newNote.folder}
          onClose={() => setNewNote(null)}
          onCreated={(relativePath) => {
            setNewNote(null)
            setVaultTick((tick) => tick + 1)
            void openEntry({ name: relativePath.split('/').pop() ?? relativePath, relativePath, kind: 'note' }, true)
          }}
        />
      ) : null}
      {peek ? (
        <aside data-region="activity" className="activity activity-peek" data-testid="task-peek">
          <TaskDetail
            key={peek.taskId}
            taskId={peek.taskId}
            compact
            onBack={() => setPeek(null)}
            onExpand={() => {
              const current = peek
              setPeek(null)
              void show({ kind: 'task', taskId: current.taskId, boardId: current.boardId, origin: current.origin })
            }}
            onOpenFile={(path) => void openEntry({ name: path.split('/').pop() ?? path, relativePath: path, kind: 'note' }, true)}
            onOpenLink={(target, fromPath) => void openLink(target, fromPath)}
            onOpenTask={(taskId) => setPeek({ ...peek, taskId })}
          />
        </aside>
      ) : sideHidden ? null : <ActivityRegion vaultPath={session?.state === 'ready' ? session.path : null} onOpenNote={(relativePath) => void openEntry({ name: relativePath.split('/').pop() ?? relativePath, relativePath, kind: 'note' }, true)} />}
      {peek ? null : (
        <button type="button" className="side-toggle" data-testid="side-toggle" aria-pressed={!sideHidden} title={sideHidden ? 'Show the side panel' : 'Hide the side panel'} aria-label={sideHidden ? 'Show the side panel' : 'Hide the side panel'} onClick={toggleSide}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2.2" /><path d="M10 3v10" />{sideHidden ? null : <rect x="10.6" y="3.4" width="3" height="9.2" rx="1" fill="currentColor" stroke="none" opacity="0.45" />}</svg>
        </button>
      )}
      {touring && !capturing && !switcher && !newNote && !aboutOpen && !closePrompt ? <Tour onClose={() => setTouring(false)} /> : null}
      {aboutOpen ? <AboutDialog versions={versions} onClose={() => setAboutOpen(false)} /> : null}
      {closePrompt ? (
        <ClosePromptDialog
          prompt={closePrompt}
          onChoose={(choice) => {
            window.flow?.respondClose(closePrompt.id, choice)
            setClosePrompt(null)
          }}
        />
      ) : null}
    </div>
    </ActivityProvider>
    </WorkspaceProvider>
  )
}

function ActivityRegion(props: { vaultPath: string | null; onOpenNote: (relativePath: string) => void }) {
  const activity = useActivity()
  return <ActivityPanel cards={activity.snapshot.cards} vaultPath={props.vaultPath} onOpenNote={props.onOpenNote} />
}

const TABS_KEY = 'karto.tabs'
const RECENT_KEY = 'karto.recent'
/** Folders remembered on this Mac; the one used longest ago makes room. */
const KEPT_FOLDERS = 12

function readAll(key: string): Array<[string, unknown]> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value.filter((item): item is [string, unknown] => Array.isArray(item) && typeof item[0] === 'string') : []
  } catch {
    return []
  }
}

function readLocal(key: string, vault: string): unknown {
  return readAll(key).find(([path]) => path === vault)?.[1]
}

function writeLocal(key: string, vault: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify([[vault, value], ...readAll(key).filter(([path]) => path !== vault)].slice(0, KEPT_FOLDERS)))
  } catch {
    // Not kept this time; the tabs themselves are as they were.
  }
}

function readRecent(vault: string): string[] {
  const value = readLocal(RECENT_KEY, vault)
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function keepRecent(vault: string, keys: string[]): string[] {
  writeLocal(RECENT_KEY, vault, keys)
  return keys
}

/** What is certainly not in the folder any more; nothing when the folder could not be asked. */
function goneFrom(there: readonly string[] | null): (at: Selection) => boolean {
  if (!there) return () => false
  const known = new Set(there)
  return (at) => {
    const path = selectionPath(at)
    return path !== null && path !== '' && !known.has(path)
  }
}
