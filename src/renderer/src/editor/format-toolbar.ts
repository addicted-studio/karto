import type { Extension } from '@codemirror/state'
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { makeLink, toggleInline, toggleLinePrefix, type FormatChange, type InlineMark, type LinePrefix } from '../../../domain/format'

interface ToolbarButton {
  id: string
  label: string
  title: string
  apply: (text: string, from: number, to: number) => FormatChange
}

const BUTTONS: ToolbarButton[] = [
  inline('bold', 'B', 'Bold', '**'),
  inline('italic', 'I', 'Italic', '*'),
  inline('strike', 'S', 'Strikethrough', '~~'),
  inline('mark', '🖍', 'Highlight (⇧⌘H)', '=='),
  inline('code', '<>', 'Code', '`'),
  { id: 'link', label: '[[ ]]', title: 'Link to a note', apply: makeLink },
  line('h1', 'H1', 'Heading 1', '# '),
  line('h2', 'H2', 'Heading 2', '## '),
  line('h3', 'H3', 'Heading 3', '### '),
  line('bullet', '•', 'Bullet list', '- '),
  line('number', '1.', 'Numbered list', '1. '),
  line('check', '☐', 'Checkbox', '- [ ] '),
  line('quote', '“', 'Quote', '> '),
]

function inline(id: string, label: string, title: string, mark: InlineMark): ToolbarButton {
  return { id, label, title, apply: (text, from, to) => toggleInline(text, from, to, mark) }
}

function line(id: string, label: string, title: string, prefix: LinePrefix): ToolbarButton {
  return { id, label, title, apply: (text, from, to) => toggleLinePrefix(text, from, to, prefix) }
}

/**
 * A small toolbar above the selection: bold, italic, code, link, headings, lists, quote. Shows only while text
 * is selected and the editor has focus; every button is one change the editor can undo.
 */
/** ⇧⌘H marks the selection with the highlighter, or takes the mark off. */
function highlightSelection(view: EditorView): boolean {
  const { from, to } = view.state.selection.main
  if (from === to) return false
  const change = toggleInline(view.state.doc.toString(), from, to, '==')
  view.dispatch({ changes: { from: change.from, to: change.to, insert: change.insert }, selection: { anchor: change.anchor, head: change.head }, userEvent: 'input.format' })
  return true
}

export function formatToolbar(): Extension {
  return [keymap.of([{ key: 'Mod-Shift-h', run: highlightSelection }]), toolbarPlugin()]
}

function toolbarPlugin(): Extension {
  return ViewPlugin.fromClass(class {
    bar: HTMLDivElement | null = null

    constructor(private readonly view: EditorView) {
      this.paint()
    }

    update(update: ViewUpdate): void {
      if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged) this.paint()
    }

    paint(): void {
      const { from, to } = this.view.state.selection.main
      if (from === to || !this.view.hasFocus) {
        this.close()
        return
      }
      const bar = this.bar ?? this.mount()
      // Layout may not be read during an update; measure in the next read phase and place the bar then.
      this.view.requestMeasure({
        read: (view) => {
          const start = view.coordsAtPos(from)
          const end = view.coordsAtPos(to)
          const host = view.dom.getBoundingClientRect()
          return start ? { start, end, host, width: bar.offsetWidth } : null
        },
        write: (measured) => {
          if (!measured || this.bar !== bar) return
          const { start, end, host, width } = measured
          const sameLine = end && Math.abs(end.top - start.top) < 2
          const centre = sameLine && end ? (start.left + end.left) / 2 - host.left : start.left - host.left
          // Keep the whole bar over the editor, so its ends never fall under the sidebar or off the sheet.
          const half = width / 2
          const left = host.width > width ? Math.min(Math.max(centre, half), host.width - half) : half
          bar.style.left = `${left}px`
          bar.style.top = `${start.top - host.top}px`
          bar.dataset.placed = 'true'
        },
      })
    }

    mount(): HTMLDivElement {
      const bar = document.createElement('div')
      bar.className = 'format-toolbar'
      bar.setAttribute('role', 'toolbar')
      bar.dataset.testid = 'format-toolbar'
      bar.dataset.placed = 'false'
      for (const button of BUTTONS) {
        const element = document.createElement('button')
        element.type = 'button'
        element.className = 'format-button'
        element.dataset.format = button.id
        element.textContent = button.label
        element.title = button.title
        element.setAttribute('aria-label', button.title)
        element.addEventListener('mousedown', (event) => {
          event.preventDefault()
          this.run(button)
        })
        bar.append(element)
      }
      this.view.dom.append(bar)
      this.bar = bar
      return bar
    }

    run(button: ToolbarButton): void {
      const { from, to } = this.view.state.selection.main
      if (from === to) return
      const change = button.apply(this.view.state.doc.toString(), from, to)
      this.view.dispatch({
        changes: { from: change.from, to: change.to, insert: change.insert },
        selection: { anchor: change.anchor, head: change.head },
        userEvent: 'input.format',
      })
      this.view.focus()
    }

    close(): void {
      this.bar?.remove()
      this.bar = null
    }

    destroy(): void {
      this.close()
    }
  })
}
