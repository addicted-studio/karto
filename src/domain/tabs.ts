/**
 * The tabs of the main area. Each tab keeps the screens opened in it, where it is in that list, and how far each
 * was scrolled. Everything here is a plain value in, a plain value out: the shell decides when a change may
 * happen (words not saved yet are written first), this file only says what the tabs are after it.
 */
import { mapPath, placed, type PlaceTarget } from '../shared/place'
import { sameSelection, selectionPath, type Selection } from '../shared/selection'

export interface TabEntry {
  at: Selection
  scroll: number
  /** What the screen itself wants back: the page and zoom of a PDF, the place on a canvas. */
  view?: unknown
}

export interface Tab {
  id: string
  stack: TabEntry[]
  index: number
}

export interface TabsState {
  tabs: Tab[]
  active: string
  /** The last closed on top, with the place it had. */
  closed: Array<{ tab: Tab; position: number }>
  /** The number the next tab is named by. */
  next: number
  /** How many tabs were opened beside the active one since it came to the front: they line up in order. */
  beside: number
}

const HISTORY_LIMIT = 100
const CLOSED_LIMIT = 20
const TABS_LIMIT = 100

const entry = (at: Selection): TabEntry => ({ at, scroll: 0 })

export function newTabs(at: Selection = { kind: 'home' }): TabsState {
  return { tabs: [{ id: 't1', stack: [entry(at)], index: 0 }], active: 't1', closed: [], next: 2, beside: 0 }
}

export function activeTab(state: TabsState): Tab {
  return state.tabs.find((tab) => tab.id === state.active) ?? state.tabs[0]!
}

export function entryOf(tab: Tab): TabEntry {
  return tab.stack[tab.index]!
}

export function currentSelection(state: TabsState): Selection {
  return entryOf(activeTab(state)).at
}

export function canTravel(state: TabsState): { back: boolean; forward: boolean } {
  const tab = activeTab(state)
  return { back: tab.index > 0, forward: tab.index < tab.stack.length - 1 }
}

function withTab(state: TabsState, id: string, change: (tab: Tab) => Tab): TabsState {
  return { ...state, tabs: state.tabs.map((tab) => (tab.id === id ? change(tab) : tab)) }
}

/** A screen opened in the active tab. The place it already shows is not a new step. */
export function openHere(state: TabsState, at: Selection): TabsState {
  return withTab(state, state.active, (tab) => {
    const current = entryOf(tab)
    if (sameSelection(current.at, at)) return { ...tab, stack: tab.stack.map((item, index) => (index === tab.index ? { ...item, at } : item)) }
    const stack = [...tab.stack.slice(0, tab.index + 1), entry(at)].slice(-HISTORY_LIMIT)
    return { ...tab, stack, index: stack.length - 1 }
  })
}

/** A screen opened in a tab of its own: behind the active one, or in front. */
export function openTab(state: TabsState, at: Selection, front: boolean): TabsState {
  if (state.tabs.length >= TABS_LIMIT) return front ? openHere(state, at) : state
  const tab: Tab = { id: `t${state.next}`, stack: [entry(at)], index: 0 }
  const position = state.tabs.findIndex((item) => item.id === state.active) + 1 + state.beside
  const tabs = [...state.tabs.slice(0, position), tab, ...state.tabs.slice(position)]
  return { ...state, tabs, next: state.next + 1, ...(front ? { active: tab.id, beside: 0 } : { beside: state.beside + 1 }) }
}

export function travelTab(state: TabsState, step: -1 | 1): TabsState {
  const tab = activeTab(state)
  if (!tab.stack[tab.index + step]) return state
  return withTab(state, tab.id, (item) => ({ ...item, index: item.index + step }))
}

export function activateTab(state: TabsState, id: string): TabsState {
  if (id === state.active || !state.tabs.some((tab) => tab.id === id)) return state
  return { ...state, active: id, beside: 0 }
}

/** The tab to the right or left, around the ends. */
export function stepTab(state: TabsState, step: -1 | 1): TabsState {
  const index = state.tabs.findIndex((tab) => tab.id === state.active)
  return activateTab(state, state.tabs[(index + step + state.tabs.length) % state.tabs.length]!.id)
}

/** ⌘1…⌘8 by place, ⌘9 the last one. */
export function tabAt(state: TabsState, number: number): TabsState {
  const tab = number === 9 ? state.tabs[state.tabs.length - 1] : state.tabs[number - 1]
  return tab ? activateTab(state, tab.id) : state
}

/** The last tab does not close: closing it is closing the window, which is not for this file to do. */
export function closeTab(state: TabsState, id: string): TabsState {
  const position = state.tabs.findIndex((tab) => tab.id === id)
  if (position < 0 || state.tabs.length === 1) return state
  const tabs = state.tabs.filter((tab) => tab.id !== id)
  const active = state.active === id ? tabs[Math.min(position, tabs.length - 1)]!.id : state.active
  return { ...state, tabs, active, beside: 0, closed: [...state.closed, { tab: state.tabs[position]!, position }].slice(-CLOSED_LIMIT) }
}

export function reopenTab(state: TabsState): TabsState {
  const last = state.closed[state.closed.length - 1]
  if (!last || state.tabs.length >= TABS_LIMIT) return state
  // A new name: the old one may be held by something still on its way.
  const tab = { ...last.tab, id: `t${state.next}` }
  const position = Math.min(last.position, state.tabs.length)
  return { ...state, tabs: [...state.tabs.slice(0, position), tab, ...state.tabs.slice(position)], active: tab.id, closed: state.closed.slice(0, -1), next: state.next + 1, beside: 0 }
}

export function placeTab(state: TabsState, id: string, at: PlaceTarget): TabsState {
  return { ...state, tabs: placed(state.tabs, (tab) => tab.id, id, at), beside: 0 }
}

/** How far the active screen is scrolled, and what it wants back, noted before it is left. */
export function noteView(state: TabsState, scroll: number, view?: unknown): TabsState {
  return withTab(state, state.active, (tab) => ({
    ...tab,
    stack: tab.stack.map((item, index) => (index === tab.index ? { at: item.at, scroll, ...(view === undefined ? {} : { view }) } : item)),
  }))
}

function everyTab(state: TabsState, change: (tab: Tab) => Tab): TabsState {
  return { ...state, tabs: state.tabs.map(change), closed: state.closed.map((item) => ({ ...item, tab: change(item.tab) })) }
}

/** Files or folders have new paths: every tab, its history and the closed tabs follow. */
export function movedPaths(state: TabsState, moved: ReadonlyArray<readonly [string, string]>): TabsState {
  return everyTab(state, (tab) => ({
    ...tab,
    stack: tab.stack.map((item) => {
      const path = selectionPath(item.at)
      if (path === null) return item
      const now = mapPath(moved, path)
      return now === path ? item : { ...item, at: { ...item.at, relativePath: now } as Selection }
    }),
  }))
}

/** Drops the screens that are gone from one tab, joining neighbours that became the same place; null when none is left. */
function without(tab: Tab, gone: (at: Selection) => boolean, keepCurrent: boolean): Tab | null {
  const stack: TabEntry[] = []
  let index = -1
  tab.stack.forEach((item, position) => {
    const here = position === tab.index
    if (gone(item.at) && !(keepCurrent && here)) {
      // The place just before a missing one is where the tab is now.
      if (here) index = stack.length - 1
      return
    }
    const last = stack[stack.length - 1]
    if (last && sameSelection(last.at, item.at)) {
      if (here) { stack[stack.length - 1] = item; index = stack.length - 1 }
      return
    }
    stack.push(item)
    if (here) index = stack.length - 1
  })
  if (stack.length === 0) return null
  return { ...tab, stack, index: Math.max(0, index) }
}

/**
 * Files are gone. Tabs behind drop them and close when nothing is left; the tab in front keeps the screen it
 * shows, which says the file is no longer there, so nothing changes under the reader's eyes.
 */
export function dropMissing(state: TabsState, gone: (at: Selection) => boolean): TabsState {
  const tabs = state.tabs.flatMap((tab) => without(tab, gone, tab.id === state.active) ?? [])
  const closed = state.closed.flatMap((item) => {
    const tab = without(item.tab, gone, false)
    return tab ? [{ ...item, tab }] : []
  })
  return { ...state, tabs, closed, beside: 0 }
}

/** Every file and folder the tabs know, for asking which are still there. */
export function tabPaths(state: TabsState): string[] {
  const paths = new Set<string>()
  for (const tab of [...state.tabs, ...state.closed.map((item) => item.tab)]) {
    for (const item of tab.stack) {
      const path = selectionPath(item.at)
      if (path !== null) paths.add(path)
    }
  }
  return [...paths]
}

/* ---------- kept between runs ---------- */

const SAVED_HISTORY = 30

/** The open tabs as text. The closed ones are for this run only. */
export function serializeTabs(state: TabsState): string {
  return JSON.stringify({
    version: 1,
    active: state.tabs.findIndex((tab) => tab.id === state.active),
    tabs: state.tabs.map((tab) => {
      const from = Math.max(0, Math.min(tab.index - SAVED_HISTORY / 2, tab.stack.length - SAVED_HISTORY))
      return { index: tab.index - from, stack: tab.stack.slice(from, from + SAVED_HISTORY) }
    }),
  })
}

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

const PATH_KINDS = ['note', 'folder', 'base', 'canvas', 'pdf']
const PLAIN_KINDS = ['home', 'inbox', 'reviews', 'agents', 'settings', 'today', 'meetings', 'graph']

function parseSelection(value: unknown): Selection | null {
  const at = record(value)
  const kind = at.kind
  if (typeof kind !== 'string') return null
  if (PATH_KINDS.includes(kind)) return typeof at.relativePath === 'string' && (at.relativePath.length > 0 || kind === 'folder') ? (at as Selection) : null
  if (kind === 'board') return typeof at.boardId === 'string' ? (at as Selection) : null
  if (kind === 'task') return typeof at.taskId === 'string' ? (at as Selection) : null
  if (kind === 'helper') return typeof at.helperId === 'string' ? (at as Selection) : null
  if (kind === 'shared') return typeof at.id === 'string' && typeof at.title === 'string' ? (at as Selection) : null
  return PLAIN_KINDS.includes(kind) ? (at as Selection) : null
}

/** The tabs of the last run; null when the text is not one Karto wrote or holds nothing. */
export function parseTabs(text: string | null): TabsState | null {
  if (!text) return null
  let saved: Record<string, unknown>
  try {
    saved = record(JSON.parse(text))
  } catch {
    return null
  }
  if (saved.version !== 1 || !Array.isArray(saved.tabs)) return null
  const tabs: Tab[] = []
  let active = 0
  saved.tabs.slice(0, TABS_LIMIT).forEach((value, position) => {
    const tab = record(value)
    if (!Array.isArray(tab.stack)) return
    let index = 0
    const stack: TabEntry[] = []
    tab.stack.slice(-HISTORY_LIMIT).forEach((raw, at) => {
      const item = record(raw)
      const selection = parseSelection(item.at)
      if (selection) stack.push({ at: selection, scroll: typeof item.scroll === 'number' && item.scroll >= 0 ? item.scroll : 0, ...(item.view === undefined ? {} : { view: item.view }) })
      if (at === tab.index) index = Math.max(0, stack.length - 1)
    })
    if (stack.length === 0) return
    if (position === saved.active) active = tabs.length
    tabs.push({ id: `t${tabs.length + 1}`, stack, index: Math.min(index, stack.length - 1) })
  })
  if (tabs.length === 0) return null
  return { tabs, active: tabs[active]!.id, closed: [], next: tabs.length + 1, beside: 0 }
}

/** The saved tabs without what is no longer in the folder; Home when nothing is left. */
export function restoredTabs(saved: TabsState, gone: (at: Selection) => boolean): TabsState {
  const tabs = saved.tabs.flatMap((tab) => without(tab, gone, false) ?? [])
  if (tabs.length === 0) return newTabs()
  const before = saved.tabs.findIndex((tab) => tab.id === saved.active)
  const active = tabs.find((tab) => tab.id === saved.active)
    ?? tabs.find((tab) => saved.tabs.findIndex((item) => item.id === tab.id) > before)
    ?? tabs[tabs.length - 1]!
  return { ...saved, tabs, active: active.id, beside: 0 }
}
