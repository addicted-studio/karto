import { describe, expect, it } from 'vitest'
import { activateTab, activeTab, canTravel, closeTab, currentSelection, dropMissing, movedPaths, newTabs, noteView, openHere, openTab, parseTabs, placeTab, reopenTab, restoredTabs, serializeTabs, stepTab, tabAt, tabPaths, travelTab, entryOf, type TabsState } from '../src/domain/tabs'
import { tabChanges, type TabChange } from '../src/domain/tab-changes'
import { selectionPath, type Selection } from '../src/shared/selection'

const note = (relativePath: string): Selection => ({ kind: 'note', relativePath })
const paths = (state: TabsState): Array<string | null> => state.tabs.map((tab) => selectionPath(entryOf(tab).at))
const goneAre = (...gone: string[]) => (at: Selection): boolean => gone.includes(selectionPath(at) ?? '')

/** Three notes in three tabs, the first in front. */
function three(): TabsState {
  let state = openHere(newTabs(), note('a.md'))
  state = openTab(state, note('b.md'), false)
  return openTab(state, note('c.md'), false)
}

describe('tabs', () => {
  it('opens in the same tab and keeps one history per tab', () => {
    let state = openHere(newTabs(), note('a.md'))
    state = openTab(state, note('b.md'), true)
    state = openHere(state, note('c.md'))
    expect(canTravel(state)).toEqual({ back: true, forward: false })
    state = travelTab(state, -1)
    expect(currentSelection(state)).toEqual(note('b.md'))
    expect(canTravel(state)).toEqual({ back: false, forward: true })
    state = activateTab(state, state.tabs[0]!.id)
    expect(currentSelection(state)).toEqual(note('a.md'))
    expect(currentSelection(travelTab(state, -1))).toEqual({ kind: 'home' })
    // A step from the middle forgets what was forward.
    state = openHere(travelTab(state, -1), note('d.md'))
    expect(canTravel(state).forward).toBe(false)
  })

  it('does not make a step of the place already open, and takes the newest page of a PDF', () => {
    let state = openHere(newTabs(), { kind: 'pdf', relativePath: 'a.pdf', page: 3 })
    const steps = activeTab(state).stack.length
    state = openHere(state, { kind: 'pdf', relativePath: 'a.pdf', page: 7 })
    expect(activeTab(state).stack).toHaveLength(steps)
    expect(currentSelection(state)).toMatchObject({ page: 7 })
  })

  it('lines up background tabs after the active one, in the order they were opened', () => {
    const state = three()
    expect(paths(state)).toEqual(['a.md', 'b.md', 'c.md'])
    expect(currentSelection(state)).toEqual(note('a.md'))
  })

  it('steps around the ends and goes by number, 9 being the last', () => {
    const state = three()
    expect(currentSelection(stepTab(state, -1))).toEqual(note('c.md'))
    expect(currentSelection(stepTab(stepTab(state, -1), 1))).toEqual(note('a.md'))
    expect(currentSelection(tabAt(state, 2))).toEqual(note('b.md'))
    expect(currentSelection(tabAt(state, 9))).toEqual(note('c.md'))
    expect(tabAt(state, 7)).toBe(state)
  })

  it('closes to the neighbour, leaves the last tab alone and reopens in the old place with its history', () => {
    let state = tabAt(three(), 2)
    state = openHere(state, note('b2.md'))
    state = closeTab(state, state.active)
    expect(paths(state)).toEqual(['a.md', 'c.md'])
    expect(currentSelection(state)).toEqual(note('c.md'))
    state = reopenTab(state)
    expect(paths(state)).toEqual(['a.md', 'b2.md', 'c.md'])
    expect(currentSelection(travelTab(state, -1))).toEqual(note('b.md'))
    expect(new Set(state.tabs.map((tab) => tab.id)).size).toBe(3)
    const one = openHere(newTabs(), note('a.md'))
    expect(closeTab(one, one.active)).toBe(one)
    expect(reopenTab(one)).toBe(one)
  })

  it('closing a tab behind keeps the one in front', () => {
    const state = three()
    expect(currentSelection(closeTab(state, state.tabs[2]!.id))).toEqual(note('a.md'))
  })

  it('moves a tab by dragging', () => {
    const state = three()
    expect(paths(placeTab(state, state.tabs[2]!.id, { target: state.tabs[0]!.id, edge: 'top' }))).toEqual(['c.md', 'a.md', 'b.md'])
  })

  it('keeps the scroll and what a screen wants back in its own entry', () => {
    let state = noteView(three(), 420, { page: 5 })
    state = activateTab(state, state.tabs[1]!.id)
    expect(entryOf(activeTab(state))).toMatchObject({ scroll: 0 })
    state = activateTab(state, state.tabs[0]!.id)
    expect(entryOf(activeTab(state))).toMatchObject({ scroll: 420, view: { page: 5 } })
  })

  it('follows a renamed file and a moved folder in front, behind, in histories and in closed tabs', () => {
    let state = openHere(newTabs(), note('Old/a.md'))
    state = openTab(state, note('Old/b.md'), false)
    state = openTab(state, { kind: 'folder', relativePath: 'Old' }, false)
    state = openTab(state, note('Older/x.md'), false)
    state = closeTab(state, state.tabs[1]!.id)
    state = openHere(state, note('z.md'))
    state = movedPaths(state, [['Old', 'New/Place']])
    expect(currentSelection(travelTab(state, -1))).toEqual(note('New/Place/a.md'))
    expect(paths(state)).toEqual(['z.md', 'New/Place', 'Older/x.md'])
    expect(paths(reopenTab(state))).toContain('New/Place/b.md')
  })

  it('drops deleted files behind, closes tabs left with nothing and leaves the screen in front', () => {
    let state = three()
    state = dropMissing(state, goneAre('a.md', 'b.md'))
    expect(paths(state)).toEqual(['a.md', 'c.md'])
    // With a history before it, the tab goes back one step instead of closing.
    let deep = openTab(openHere(newTabs(), note('front.md')), note('kept.md'), true)
    deep = openHere(deep, note('gone.md'))
    deep = activateTab(deep, deep.tabs[0]!.id)
    expect(paths(dropMissing(deep, goneAre('gone.md')))).toEqual(['front.md', 'kept.md'])
  })
})

describe('tabs kept between runs', () => {
  it('come back as they were', () => {
    let state = noteView(tabAt(three(), 3), 88, { screen: { page: 2 } })
    state = openHere(state, { kind: 'task', taskId: 'x', boardId: null, origin: 'file' })
    const back = parseTabs(serializeTabs(state))!
    expect(back.tabs.map((tab) => ({ stack: tab.stack, index: tab.index }))).toEqual(state.tabs.map((tab) => ({ stack: tab.stack, index: tab.index })))
    expect(currentSelection(back)).toEqual(currentSelection(state))
    expect(currentSelection(openTab(back, note('n.md'), true))).toEqual(note('n.md'))
  })

  it('without missing files; Home when nothing is left', () => {
    const saved = parseTabs(serializeTabs(tabAt(three(), 2)))!
    const back = restoredTabs(saved, goneAre('b.md'))
    expect(paths(back)).toEqual(['a.md', 'c.md'])
    expect(currentSelection(back)).toEqual(note('c.md'))
    const only = parseTabs(JSON.stringify({ version: 1, active: 0, tabs: [{ index: 0, stack: [{ at: note('b.md'), scroll: 0 }] }] }))!
    expect(currentSelection(restoredTabs(only, goneAre('b.md')))).toEqual({ kind: 'home' })
  })

  it('nothing comes from a text that is not ours', () => {
    for (const text of [null, '', 'null', '{', '[]', '{"version":2,"tabs":[]}', '{"version":1,"tabs":[{"stack":[{"at":{"kind":"evil"}}]}]}', '{"version":1,"tabs":[{"stack":[{"at":{"kind":"note"}}]}]}']) expect(parseTabs(text)).toBeNull()
  })

  it('a long history is cut around the place in it', () => {
    let state = newTabs()
    for (let index = 0; index < 90; index += 1) state = openHere(state, note(`${index}.md`))
    for (let index = 0; index < 40; index += 1) state = travelTab(state, -1)
    const back = parseTabs(serializeTabs(state))!
    expect(currentSelection(back)).toEqual(currentSelection(state))
    expect(back.tabs[0]!.stack.length).toBeLessThanOrEqual(30)
    expect(tabPaths(back)).toContain(selectionPath(currentSelection(state)))
  })
})

describe('leaving a screen with words not saved yet', () => {
  /** One note in front with a draft; a save takes a moment and goes to the path the note has when it starts. */
  function desk(start: TabsState) {
    let state = start
    const files = new Map<string, string>()
    const drafts = new Map<string, string>()
    const blocked: TabChange[] = []
    const order: string[] = []
    let failing = false
    const front = (): string => selectionPath(currentSelection(state)) ?? ''
    const go = tabChanges({
      state: () => state,
      put: (next) => { state = next },
      leave: (change) => {
        // What the real screen loses when it goes away.
        if (drafts.size > 0) throw new Error(`lost: ${[...drafts.keys()].join()}`)
        state = change(state)
        order.push(front())
      },
      write: async () => {
        while (drafts.size > 0) {
          if (failing) return false
          const [path, text] = [...drafts][0]!
          await new Promise((resolve) => setTimeout(resolve, 5))
          files.set(path, text)
          if (drafts.get(path) === text) drafts.delete(path)
        }
        return true
      },
      blocked: (change) => { blocked.push(change) },
    })
    return { go, files, drafts, blocked, order, type: (text: string) => drafts.set(front(), text), fail: (value: boolean) => { failing = value }, state: () => state, front }
  }

  it('writes the note to its own file before the switch, however fast the switches come', async () => {
    const at = desk(three())
    at.type('one')
    const switches = [at.go((state) => stepTab(state, 1)), at.go((state) => stepTab(state, 1)), at.go((state) => stepTab(state, 1)), at.go((state) => tabAt(state, 2))]
    // Still typing while the first save is on its way.
    at.type('one two')
    expect(at.front()).toBe('a.md')
    expect(await Promise.all(switches)).toEqual([true, true, true, true])
    expect(at.order).toEqual(['b.md', 'c.md', 'a.md', 'b.md'])
    expect([...at.files]).toEqual([['a.md', 'one two']])
  })

  it('stays when the save fails, and the later switch works once it is saved', async () => {
    const at = desk(three())
    at.type('mine')
    at.fail(true)
    expect(await at.go((state) => stepTab(state, 1))).toBe(false)
    expect(await at.go((state) => closeTab(state, state.active))).toBe(false)
    expect(at.front()).toBe('a.md')
    expect(at.state().tabs).toHaveLength(3)
    expect(at.drafts.get('a.md')).toBe('mine')
    expect(at.blocked).toHaveLength(2)
    at.fail(false)
    expect(await at.go(at.blocked[0]!)).toBe(true)
    expect(at.files.get('a.md')).toBe('mine')
    expect(at.front()).toBe('b.md')
  })

  it('opening or closing a tab behind does not wait for anything', async () => {
    const at = desk(three())
    at.type('draft')
    at.fail(true)
    expect(await at.go((state) => openTab(state, note('d.md'), false))).toBe(true)
    expect(await at.go((state) => closeTab(state, state.tabs[2]!.id))).toBe(true)
    expect(at.drafts.get('a.md')).toBe('draft')
  })

  it('a rename while the switch waits is seen by the switch', async () => {
    const at = desk(three())
    at.type('x')
    const switching = at.go((state) => stepTab(state, 1))
    await at.go((state) => movedPaths(state, [['b.md', 'Folder/b.md']]))
    await switching
    expect(at.front()).toBe('Folder/b.md')
  })
})
