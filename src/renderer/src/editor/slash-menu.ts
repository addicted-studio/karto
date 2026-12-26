import { Facet, Prec, type Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { slashItems, slashQuery, type SlashItem } from '../../../domain/slash-menu'

/** What Page inside does: given the range the slash took, the screen makes the page and puts its link there. */
export const pageInsideFacet = Facet.define<(view: EditorView, from: number, to: number) => void, ((view: EditorView, from: number, to: number) => void) | null>({
  combine: (values) => values[0] ?? null,
})

const slashPlugin = ViewPlugin.fromClass(class {
  menu: HTMLDivElement | null = null
  selected = 0
  items: SlashItem[] = []
  range: { from: number; to: number } | null = null
  hiddenKey: string | null = null

  constructor(private readonly view: EditorView) {
    this.paint()
  }

  update(update: ViewUpdate): void {
    // The menu is placed from the editor's layout, which may not be read while the editor is updating.
    if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged) this.view.requestMeasure({ key: this, read: () => null, write: () => this.paint() })
  }

  paint(): void {
    const next = slashAtCursor(this.view)
    const key = next ? `${next.from}:${next.to}:${next.items.map((item) => item.id).join(',')}` : null
    if (!next || next.items.length === 0) {
      this.hiddenKey = null
      this.close()
      return
    }
    if (key === this.hiddenKey) return
    this.items = next.items
    this.range = { from: next.from, to: next.to }
    if (this.selected >= this.items.length) this.selected = 0
    const menu = this.menu ?? this.mount()
    menu.replaceChildren()
    this.items.forEach((item, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'slash-item'
      button.textContent = item.label
      button.setAttribute('aria-selected', index === this.selected ? 'true' : 'false')
      button.addEventListener('mousedown', (event) => {
        event.preventDefault()
        this.choose(index)
      })
      menu.append(button)
    })
    const coords = this.view.coordsAtPos(next.to)
    if (!coords) return
    const host = this.view.dom.getBoundingClientRect()
    menu.style.left = `${coords.left - host.left}px`
    menu.style.top = `${coords.bottom - host.top + 6}px`
  }

  move(delta: number): boolean {
    if (!this.menu || this.items.length === 0) return false
    this.selected = (this.selected + delta + this.items.length) % this.items.length
    this.paint()
    return true
  }

  choose(index = this.selected): boolean {
    const item = this.items[index]
    const range = this.range
    if (!item || !range) return false
    if (item.action === 'page') {
      const make = this.view.state.facet(pageInsideFacet)
      this.close()
      if (make) make(this.view, range.from, range.to)
      return true
    }
    this.view.dispatch({
      changes: { from: range.from, to: range.to, insert: item.insert },
      selection: { anchor: range.from + item.cursor },
    })
    this.view.focus()
    this.close()
    return true
  }

  open(): boolean {
    return this.menu !== null
  }

  dismiss(): boolean {
    if (!this.menu) return false
    const next = slashAtCursor(this.view)
    this.hiddenKey = next ? `${next.from}:${next.to}:${next.items.map((item) => item.id).join(',')}` : null
    this.close()
    return true
  }

  destroy(): void {
    this.close()
  }

  private mount(): HTMLDivElement {
    const menu = document.createElement('div')
    menu.className = 'slash-menu'
    menu.setAttribute('role', 'listbox')
    this.view.dom.append(menu)
    this.menu = menu
    return menu
  }

  private close(): void {
    this.menu?.remove()
    this.menu = null
    this.items = []
    this.range = null
    this.selected = 0
  }
})

export function slashMenu(): Extension {
  return [
    slashPlugin,
    Prec.highest(keymap.of([
      { key: 'ArrowDown', run: (view) => view.plugin(slashPlugin)?.move(1) ?? false },
      { key: 'ArrowUp', run: (view) => view.plugin(slashPlugin)?.move(-1) ?? false },
      { key: 'Enter', run: (view) => view.plugin(slashPlugin)?.choose() ?? false },
      { key: 'Escape', run: (view) => view.plugin(slashPlugin)?.dismiss() ?? false },
    ])),
  ]
}

function slashAtCursor(view: EditorView): { from: number; to: number; items: SlashItem[] } | null {
  const selection = view.state.selection.main
  if (selection.from !== selection.to) return null
  const line = view.state.doc.lineAt(selection.head)
  const before = view.state.sliceDoc(line.from, selection.head)
  const query = slashQuery(before)
  if (query === null) return null
  const items = slashItems(query, { pages: view.state.facet(pageInsideFacet) !== null })
  if (items.length === 0) return null
  return { from: line.from, to: selection.head, items }
}
