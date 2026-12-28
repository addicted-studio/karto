import type { SyntaxNode } from '@lezer/common'
import { syntaxTree } from '@codemirror/language'
import { Facet, Prec, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { calloutLabel, calloutTone } from '../../../shared/callouts'
import { imageEmbedPath, mediaKind } from '../../../shared/images'
import { normalizeTag } from '../../../domain/tags'
import { addColumn, addRow, lineIndexAt, splitCells } from '../../../domain/table'
import { wikiElement } from './inline-dom'
import { bareLinkLine } from '../../../domain/link-preview'
import { LinkCard } from './LinkCard'
import { parse as parseYaml } from 'yaml'
import { setNoteProperty, type PropertyValue } from '../../../domain/properties'
import { toneOf } from '../../../domain/bases'
import { BaseBlock, drawMath, EmbedView, MediaView, MermaidView, openAddress, plainAddress } from './rich'

/** What the editor does when a `[[wiki link]]` is clicked. Nothing when no screen gave a handler. */
export const noteLinkFacet = Facet.define<(target: string) => void, ((target: string) => void) | null>({
  combine: (values) => values[0] ?? null,
})

/** What the editor does when a `#tag` is clicked: a tag search, when a screen gives one. */
export const tagSearchFacet = Facet.define<(tag: string) => void, ((tag: string) => void) | null>({
  combine: (values) => values[0] ?? null,
})

const tagMark = Decoration.mark({ class: 'note-tag' })

export const notePathFacet = Facet.define<string, string>({
  combine: (values) => values[0] ?? '',
})

/**
 * Marks stay hidden while writing: bold reads as bold, a heading as a heading, a link as its label, even on
 * the cursor's line. One range at a time can show its source: Alt-click on a block, Cmd-E on the cursor's
 * block, a click on a table or on Properties. The range closes as soon as the cursor leaves it.
 */
export const setReveal = StateEffect.define<{ from: number; to: number } | null>({
  map: (value, change) => (value ? { from: change.mapPos(value.from, -1), to: change.mapPos(value.to, 1) } : null),
})

export const revealField = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, transaction) {
    let next = value
    for (const effect of transaction.effects) {
      if (effect.is(setReveal)) next = effect.value
    }
    if (next && transaction.docChanged && next === value) next = { from: transaction.changes.mapPos(next.from, -1), to: transaction.changes.mapPos(next.to, 1) }
    if (next && transaction.selection && !transaction.effects.some((effect) => effect.is(setReveal))) {
      const { from, to } = transaction.state.selection.main
      if (!intersects(from, to, next.from, next.to)) next = null
    }
    return next
  },
})

const toggleFold = StateEffect.define<number>({ map: (at, change) => change.mapPos(at) })

/** Callouts opened or closed by hand, by where they start: the rest are as `[!note]-` or `[!note]+` says. */
const foldField = StateField.define<readonly number[]>({
  create: () => [],
  update(value, transaction) {
    let next = transaction.docChanged && value.length > 0 ? value.map((at) => transaction.changes.mapPos(at)) : value
    for (const effect of transaction.effects) {
      if (effect.is(toggleFold)) next = next.includes(effect.value) ? next.filter((at) => at !== effect.value) : [...next, effect.value]
    }
    return next
  },
})

/** The lines of the block at `pos`: a table or embed candidate when there is one, else the line itself. */
function blockRangeAt(state: EditorState, pos: number): { from: number; to: number } {
  const blocks = state.field(blockWidgets, false)
  const candidate = blocks?.candidates.find((item) => pos >= item.from && pos <= item.to)
  if (candidate) return { from: candidate.from, to: candidate.to }
  const line = state.doc.lineAt(pos)
  return { from: line.from, to: line.to }
}

/** Show the source of the block under the cursor, or hide it again. */
export function toggleRevealAtCursor(view: EditorView): boolean {
  const current = view.state.field(revealField, false) ?? null
  const pos = view.state.selection.main.head
  if (current && pos >= current.from && pos <= current.to) {
    view.dispatch({ effects: setReveal.of(null) })
    return true
  }
  view.dispatch({ effects: setReveal.of(blockRangeAt(view.state, pos)) })
  return true
}

/** Backspace or Delete over a hidden mark removes the whole pair, so `**bold**` never becomes `*bold**`. */
function unwrapOnDelete(forward: boolean) {
  return (view: EditorView): boolean => {
    const { from, to, empty } = view.state.selection.main
    if (!empty) return false
    const pos = forward ? to : from
    if (unwrapWikiAt(view, pos, forward)) return true
    const tree = syntaxTree(view.state)
    const node = tree.resolveInner(pos, forward ? 1 : -1)
    const parent = node.parent
    const markNames = new Set(['EmphasisMark', 'CodeMark', 'LinkMark', 'URL'])
    const parentNames = new Set(['Emphasis', 'StrongEmphasis', 'InlineCode', 'Strikethrough', 'Link'])
    const mark = markNames.has(node.name) ? node : null
    if (!mark || !parent || !parentNames.has(parent.name)) return false
    if (forward ? mark.from !== pos : mark.to !== pos) return false
    const changes: Array<{ from: number; to: number }> = []
    let child = parent.firstChild
    while (child) {
      if (markNames.has(child.name)) changes.push({ from: child.from, to: child.to })
      child = child.nextSibling
    }
    if (changes.length === 0) return false
    const first = changes[0]!
    const anchor = forward ? pos : Math.max(first.from, pos - (parent.name === 'InlineCode' ? 1 : first.to - first.from))
    view.dispatch({ changes, selection: { anchor: view.state.changes(changes).mapPos(anchor, -1) }, userEvent: 'delete' })
    return true
  }
}

/** Backspace right after `]]` or Delete right before `[[`: the link becomes its shown text. */
function unwrapWikiAt(view: EditorView, pos: number, forward: boolean): boolean {
  const line = view.state.doc.lineAt(pos)
  for (const match of line.text.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
    if (match[1] === '!') continue
    const start = line.from + (match.index ?? 0)
    const end = start + match[0].length
    if (forward ? start !== pos : end !== pos) continue
    const raw = match[2] ?? ''
    const pipe = raw.indexOf('|')
    const shown = pipe >= 0 ? raw.slice(pipe + 1) : raw
    view.dispatch({ changes: { from: start, to: end, insert: shown }, selection: { anchor: forward ? start : start + shown.length }, userEvent: 'delete' })
    return true
  }
  return false
}

class LabelWidget extends WidgetType {
  constructor(private readonly label: string, private readonly className: string) {
    super()
  }

  eq(other: LabelWidget): boolean {
    return other.label === this.label && other.className === this.className
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = this.className
    span.textContent = this.label
    return span
  }

  ignoreEvent(): boolean {
    return false
  }
}

/** Properties that hold only the order of the pages inside: Karto's bookkeeping, not shown as Properties. */
function onlyPageOrder(yaml: string): boolean {
  const lines = yaml.split(/\r?\n/).filter((line) => line.trim().length > 0 && line.trim() !== '---')
  return lines.length > 0 && /^pages:/.test(lines[0]!) && lines.slice(1).every((line) => /^\s+-\s/.test(line))
}

/** Keys Karto keeps for itself in a page's properties: the order of its pages, a task's own block. */
const OWN_KEYS = new Set(['pages', 'karto', 'flow'])

/**
 * A page's properties as rows, as in Notion: the name on the left, the value on the right, a list as chips.
 * A click on a value edits it in place and writes the YAML back with the rest kept; Add a property adds one;
 * Edit as text shows the YAML itself. Keys Karto keeps for itself stay hidden.
 */
class PropertiesWidget extends WidgetType {
  constructor(private readonly yaml: string, private readonly quiet = false) {
    super()
  }

  eq(other: PropertiesWidget): boolean {
    return other.quiet === this.quiet && other.yaml === this.yaml
  }

  toDOM(view: EditorView): HTMLElement {
    if (this.quiet) {
      const hidden = document.createElement('div')
      hidden.className = 'note-properties-quiet'
      return hidden
    }
    const box = document.createElement('div')
    box.className = 'page-properties'
    box.dataset.testid = 'page-properties'
    let values: Record<string, unknown> = {}
    try {
      const body = this.yaml.replace(/^\uFEFF?---\r?\n/, '').replace(/\r?\n---\s*$/, '')
      const parsed: unknown = parseYaml(body)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed as Record<string, unknown>
    } catch {
      values = {}
    }
    const reveal = (): void => {
      const end = frontmatterEnd(view.state) ?? 0
      view.focus()
      view.dispatch({ selection: { anchor: Math.min(4, end) }, effects: setReveal.of({ from: 0, to: end }) })
    }
    const write = (key: string, value: PropertyValue): void => {
      const end = frontmatterEnd(view.state)
      if (end === null) return
      const whole = view.state.doc.toString()
      const edited = setNoteProperty(whole, key, value)
      if (!edited.ok || edited.text === whole) return
      const tail = whole.length - end
      view.dispatch({ changes: { from: 0, to: end, insert: edited.text.slice(0, edited.text.length - tail) } })
    }
    for (const [key, value] of Object.entries(values)) {
      if (OWN_KEYS.has(key)) continue
      const row = document.createElement('div')
      row.className = 'page-property'
      const name = document.createElement('span')
      name.className = 'page-property-name'
      name.textContent = key
      const cell = document.createElement('button')
      cell.type = 'button'
      cell.className = 'page-property-value'
      cell.dataset.key = key
      fillValue(cell, value)
      cell.addEventListener('mousedown', (event) => {
        event.preventDefault()
        if (value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
          reveal()
          return
        }
        editValue(cell, key, value, write)
      })
      row.append(name, cell)
      box.append(row)
    }
    const actions = document.createElement('div')
    actions.className = 'page-property-actions'
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'page-property-action'
    add.textContent = 'Add a property'
    add.addEventListener('mousedown', (event) => {
      event.preventDefault()
      addProperty(actions, write)
    })
    const text = document.createElement('button')
    text.type = 'button'
    text.className = 'page-property-action'
    text.textContent = 'Edit as text'
    text.addEventListener('mousedown', (event) => {
      event.preventDefault()
      reveal()
    })
    actions.append(add, text)
    box.append(actions)
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}

function plain(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (Array.isArray(value)) return value.map(plain).join(', ')
  if (typeof value === 'object') return '…'
  return String(value)
}

function fillValue(cell: HTMLElement, value: unknown): void {
  cell.replaceChildren()
  if (Array.isArray(value) && value.length > 0) {
    for (const item of value) {
      const chip = document.createElement('span')
      chip.className = 'base-chip'
      chip.dataset.tone = String(toneOf(plain(item)))
      chip.textContent = plain(item)
      cell.append(chip)
    }
    return
  }
  const text = plain(value)
  cell.textContent = text || 'Empty'
  cell.classList.toggle('page-property-empty', text.length === 0)
}

/** Turns a value into a line to type in; Enter or leaving writes it, Escape puts the value back. */
function editValue(cell: HTMLElement, key: string, value: unknown, write: (key: string, value: PropertyValue) => void): void {
  const input = document.createElement('input')
  input.className = 'page-property-input'
  const isDate = value instanceof Date || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
  input.type = isDate ? 'date' : typeof value === 'number' ? 'number' : 'text'
  input.value = plain(value)
  if (Array.isArray(value)) input.placeholder = 'Separate with commas'
  let done = false
  const finish = (save: boolean): void => {
    if (done) return
    done = true
    if (!save) {
      fillValue(cell, value)
      return
    }
    const typed = input.value.trim()
    if (typed === plain(value)) {
      fillValue(cell, value)
      return
    }
    if (Array.isArray(value)) write(key, typed.split(',').map((item) => item.trim()).filter((item) => item.length > 0))
    else if (typed.length === 0) write(key, '')
    else if (typeof value === 'number' && Number.isFinite(Number(typed))) write(key, Number(typed))
    else if (typeof value === 'boolean' && /^(true|false)$/i.test(typed)) write(key, typed.toLowerCase() === 'true')
    else write(key, typed)
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    }
  })
  input.addEventListener('blur', () => finish(true))
  cell.replaceChildren(input)
  input.focus()
}

/** A line for a new property, typed as name: value. */
function addProperty(actions: HTMLElement, write: (key: string, value: PropertyValue) => void): void {
  if (actions.querySelector('.page-property-input')) return
  const input = document.createElement('input')
  input.className = 'page-property-input'
  input.placeholder = 'name: value'
  let done = false
  const finish = (save: boolean): void => {
    if (done) return
    done = true
    input.remove()
    if (!save) return
    const typed = input.value.trim()
    const colon = typed.indexOf(':')
    const key = (colon >= 0 ? typed.slice(0, colon) : typed).trim()
    const value = colon >= 0 ? typed.slice(colon + 1).trim() : ''
    if (key.length === 0 || /[:#]/.test(key)) return
    write(key, value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1).split(',').map((item) => item.trim()).filter((item) => item.length > 0) : value)
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    }
  })
  input.addEventListener('blur', () => finish(true))
  actions.prepend(input)
  input.focus()
}

class CheckWidget extends WidgetType {
  constructor(private readonly checked: boolean, private readonly from: number) {
    super()
  }

  eq(other: CheckWidget): boolean {
    return other.checked === this.checked && other.from === this.from
  }

  toDOM(): HTMLElement {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'note-check'
    input.checked = this.checked
    input.dataset.from = String(this.from)
    input.dataset.checked = this.checked ? '1' : '0'
    return input
  }

  ignoreEvent(): boolean {
    return true
  }
}

/** A part of the note drawn by React in the editor's place for it. */
abstract class ReactWidget extends WidgetType {
  private root: Root | null = null

  constructor(protected readonly key: string, private readonly className: string, private readonly block: boolean) {
    super()
  }

  abstract content(view: EditorView): ReactElement

  eq(other: ReactWidget): boolean {
    return other.constructor === this.constructor && other.key === this.key
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement(this.block ? 'div' : 'span')
    box.className = this.className
    this.root = createRoot(box)
    this.root.render(this.content(view))
    return box
  }

  destroy(): void {
    const root = this.root
    this.root = null
    if (root) window.setTimeout(() => root.unmount(), 0)
  }

  ignoreEvent(event: Event): boolean {
    // Alt-click is the editor's: it shows the source. Everything else belongs to what is drawn.
    return !(event instanceof MouseEvent && event.altKey)
  }
}

/** A picture, a sound or a film; a click on a picture stays the editor's. */
class MediaWidget extends ReactWidget {
  constructor(raw: string, private readonly alt = '') {
    super(raw, 'note-media', false)
  }

  content(view: EditorView): ReactElement {
    return createElement(MediaView, { raw: this.key, alt: this.alt, notePath: view.state.facet(notePathFacet) })
  }

  ignoreEvent(event: Event): boolean {
    return super.ignoreEvent(event) && event.target instanceof HTMLMediaElement
  }
}

class WikiWidget extends WidgetType {
  constructor(private readonly raw: string) {
    super()
  }

  eq(other: WikiWidget): boolean {
    return other.raw === this.raw
  }

  toDOM(): HTMLElement {
    return wikiElement(this.raw)
  }

  ignoreEvent(): boolean {
    return false
  }
}

/** `![[…]]` on a line of its own: a note or its part, a canvas, a base, a file. */
class EmbedWidget extends ReactWidget {
  constructor(raw: string) {
    super(raw, 'note-embed-widget', true)
  }

  content(view: EditorView): ReactElement {
    return createElement(EmbedView, { raw: this.key, notePath: view.state.facet(notePathFacet), onOpenLink: view.state.facet(noteLinkFacet) ?? undefined })
  }
}

/** A base written in the note, in a ```base block. */
class BaseBlockWidget extends ReactWidget {
  constructor(source: string) {
    super(source, 'note-embed-widget', true)
  }

  content(view: EditorView): ReactElement {
    return createElement(BaseBlock, { source: this.key, notePath: view.state.facet(notePathFacet), onOpenLink: view.state.facet(noteLinkFacet) ?? undefined })
  }
}

/** A ```mermaid block as its diagram; a click shows the source. */
class MermaidWidget extends ReactWidget {
  constructor(text: string) {
    super(text, 'note-drawn', true)
  }

  content(): ReactElement {
    return createElement(MermaidView, { text: this.key })
  }

  ignoreEvent(): boolean {
    return false
  }
}

/** A formula; a click shows its source. */
class MathWidget extends WidgetType {
  constructor(private readonly tex: string, private readonly display: boolean) {
    super()
  }

  eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display
  }

  toDOM(): HTMLElement {
    const element = document.createElement(this.display ? 'div' : 'span')
    element.className = `note-drawn note-math${this.display ? ' note-math-block' : ''}`
    drawMath(element, this.tex, this.display)
    return element
  }

  ignoreEvent(): boolean {
    return false
  }
}

/** A link on its own line as a card. Alt-click or Cmd-E shows the address again, like any other block. */
class LinkCardWidget extends ReactWidget {
  constructor(url: string) {
    super(url, 'note-link-card', true)
  }

  content(): ReactElement {
    return createElement(LinkCard, { url: this.key })
  }
}

/** The sign that opens and closes a callout. */
class FoldWidget extends WidgetType {
  constructor(private readonly at: number, private readonly closed: boolean) {
    super()
  }

  eq(other: FoldWidget): boolean {
    return other.at === this.at && other.closed === this.closed
  }

  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'note-callout-fold'
    button.dataset.closed = String(this.closed)
    button.title = this.closed ? 'Open' : 'Close'
    button.setAttribute('aria-expanded', String(!this.closed))
    button.textContent = '›'
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      const { main } = view.state.selection
      const header = view.state.doc.lineAt(Math.min(this.at, view.state.doc.length))
      const block = calloutBlocks(view.state, header.from, header.to).find((item) => item.lines[0] === header.number)
      const end = block ? view.state.doc.line(block.lines[block.lines.length - 1]!).to : header.to
      // The cursor would keep the callout open: it steps up to the title.
      const inside = main.head > header.to && main.head <= end
      view.dispatch({ effects: toggleFold.of(header.from), ...(inside ? { selection: { anchor: header.to } } : {}) })
    })
    return button
  }

  ignoreEvent(): boolean {
    return true
  }
}

interface Span {
  from: number
  to: number
  decoration: Decoration
}

interface LineSpan {
  at: number
  decoration: Decoration
}

/** The pictures among what was pasted or dropped. */
function picturesIn(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((file) => /^image\/(png|jpeg|gif|webp|avif)$/.test(file.type))
}

/**
 * Keeps each picture beside the note and writes the line that shows it at `pos`. The text stays editable while
 * the files are written; a picture that cannot be kept leaves the note as it was and says why in the console.
 */
async function addPictures(view: EditorView, notePath: string, files: readonly File[], pos: number): Promise<void> {
  const lines: string[] = []
  for (const file of files) {
    const saved = await window.flow?.saveNoteImage({ notePath, name: file.name || null, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })
    if (saved?.ok) lines.push(saved.embed)
    else console.warn('Picture not added:', saved?.message ?? 'no answer')
  }
  if (lines.length === 0) return
  const at = Math.min(pos, view.state.doc.length)
  const line = view.state.doc.lineAt(at)
  // A picture gets a line of its own: break before it when the cursor is mid-line, and after it when text follows.
  const before = at > line.from && line.text.slice(0, at - line.from).trim().length > 0 ? '\n' : ''
  const after = line.text.slice(at - line.from).trim().length > 0 ? '\n' : ''
  const insert = `${before}${lines.join('\n')}${after}`
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: 'input.paste' })
  view.focus()
}

function pictureHandlers(notePath: string): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const files = picturesIn(event.clipboardData)
      if (files.length === 0 || notePath.length === 0) return false
      event.preventDefault()
      void addPictures(view, notePath, files, view.state.selection.main.head)
      return true
    },
    drop(event, view) {
      const files = picturesIn(event.dataTransfer)
      if (files.length === 0 || notePath.length === 0) return false
      event.preventDefault()
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head
      void addPictures(view, notePath, files, pos)
      return true
    },
  })
}

export function livePreview(notePath = ''): Extension {
  return [
    notePathFacet.of(notePath),
    pictureHandlers(notePath),
    revealField,
    foldField,
    blockWidgets,
    Prec.high(keymap.of([
      { key: 'Mod-e', run: toggleRevealAtCursor },
      { key: 'Enter', run: insertRowAtCursor },
      { key: 'Tab', run: moveCell(true) },
      { key: 'Shift-Tab', run: moveCell(false) },
      { key: 'Backspace', run: unwrapOnDelete(false) },
      { key: 'Delete', run: unwrapOnDelete(true) },
    ])),
    ViewPlugin.fromClass(class {
      decorations: DecorationSet

      atomic: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildDecorations(view)
        this.atomic = this.decorations.update({ filter: (_from, _to, value) => !value.spec.class })
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet || syntaxTree(update.state) !== syntaxTree(update.startState) || update.state.field(revealField) !== update.startState.field(revealField) || update.state.field(foldField) !== update.startState.field(foldField)) {
          this.decorations = buildDecorations(update.view)
          this.atomic = this.decorations.update({ filter: (_from, _to, value) => !value.spec.class })
        }
      }
    }, {
      decorations: (plugin) => plugin.decorations,
      // The cursor steps over a hidden mark instead of landing inside it.
      provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.atomic ?? Decoration.none),
    }),
    ViewPlugin.fromClass(class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildLineDecorations(view)
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet || syntaxTree(update.state) !== syntaxTree(update.startState) || update.state.field(revealField) !== update.startState.field(revealField) || update.state.field(foldField) !== update.startState.field(foldField)) {
          this.decorations = buildLineDecorations(update.view)
        }
      }
    }, { decorations: (plugin) => plugin.decorations }),
    EditorView.domEventHandlers({
      mousedown(event, view) {
        const target = event.target
        if (target instanceof HTMLElement && event.button === 0 && !event.altKey) {
          const tag = target.closest('.note-tag')
          const search = view.state.facet(tagSearchFacet)
          if (tag instanceof HTMLElement && search) {
            const text = tag.textContent ?? ''
            const normalized = normalizeTag(text)
            if (normalized) {
              event.preventDefault()
              search(normalized)
              return true
            }
          }
        }
        if (target instanceof HTMLElement && event.button === 0) {
          const wiki = target.closest('.note-wiki')
          const open = view.state.facet(noteLinkFacet)
          const link = target.closest('.note-link')
          if (link instanceof HTMLElement && link.dataset.href && !event.altKey) {
            event.preventDefault()
            openAddress(link.dataset.href, open)
            return true
          }
          const footnote = target.closest('.note-footnote')
          if (footnote instanceof HTMLElement && footnote.dataset.id && !event.altKey && jumpToFootnote(view, footnote.dataset.id, view.posAtDOM(footnote))) {
            event.preventDefault()
            return true
          }
          const drawn = target.closest('.note-drawn')
          if (drawn instanceof HTMLElement) {
            const pos = view.posAtDOM(drawn)
            event.preventDefault()
            view.focus()
            view.dispatch({ selection: { anchor: pos }, effects: setReveal.of(blockRangeAt(view.state, pos)) })
            return true
          }
          if (wiki instanceof HTMLElement && wiki.dataset.target && open) {
            event.preventDefault()
            open(wiki.dataset.target)
            return true
          }
        }
        if (target instanceof HTMLElement && event.button === 0) {
          // Alt-click shows the source of that block while the cursor stays in it.
          if (event.altKey) {
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
            if (pos !== null) {
              event.preventDefault()
              view.focus()
              view.dispatch({ selection: { anchor: pos }, effects: setReveal.of(blockRangeAt(view.state, pos)) })
              return true
            }
          }
        }
        if (!(target instanceof HTMLInputElement) || !target.classList.contains('note-check')) return false
        const from = Number(target.dataset.from)
        if (!Number.isInteger(from)) return false
        const checked = target.dataset.checked === '1'
        view.dispatch({ changes: { from, to: from + 3, insert: checked ? '[ ]' : '[x]' } })
        event.preventDefault()
        return true
      },
    }),
  ]
}

interface BlockCandidate {
  kind: 'table' | 'embed' | 'properties' | 'link' | 'base' | 'mermaid' | 'math'
  from: number
  to: number
  text: string
}

interface BlockState {
  candidates: BlockCandidate[]
  decorations: DecorationSet
}

/**
 * Tables and `![[embeds]]` on their own line replace whole lines, so they must come from a state field, not a view
 * plugin. The candidates are found again only when the text or the parse changes; the cursor only decides which
 * of them show as source.
 */
const blockWidgets = StateField.define<BlockState>({
  create(state) {
    const candidates = findBlockCandidates(state)
    return { candidates, decorations: blockDecorations(state, candidates) }
  },
  update(value, transaction) {
    const reparse = syntaxTree(transaction.state) !== syntaxTree(transaction.startState)
    const revealChanged = transaction.state.field(revealField) !== transaction.startState.field(revealField)
    const candidates = transaction.docChanged || reparse ? findBlockCandidates(transaction.state) : value.candidates
    if (!transaction.docChanged && !reparse && !transaction.selection && !revealChanged) return value
    return { candidates, decorations: blockDecorations(transaction.state, candidates) }
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

function findBlockCandidates(state: EditorState): BlockCandidate[] {
  const candidates: BlockCandidate[] = []
  const frontmatter = frontmatterEnd(state) ?? 0
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === 'Table') {
        const first = state.doc.lineAt(node.from)
        const lastLine = state.doc.lineAt(node.to)
        const last = lastLine.from === node.to && node.to > node.from ? state.doc.lineAt(node.to - 1) : lastLine
        // Tables edit in place (collectTable); listed here so Alt-click and Cmd-E treat the table as one block.
        if (first.from >= frontmatter) candidates.push({ kind: 'table', from: first.from, to: last.to, text: '' })
        return false
      }
      if (node.name === 'FencedCode' && node.from >= frontmatter) {
        const fence = /^(`{3,}|~{3,})[ \t]*(base|mermaid)[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*\1[ \t]*$/i.exec(state.sliceDoc(node.from, node.to))
        if (fence) candidates.push({ kind: fence[2]!.toLowerCase() as 'base' | 'mermaid', from: node.from, to: node.to, text: fence[3] ?? '' })
      }
      return node.name === 'Document'
    },
  })
  if (frontmatter > 0) candidates.push({ kind: 'properties', from: 0, to: frontmatter, text: state.sliceDoc(0, frontmatter) })
  const text = state.doc.toString()
  const pattern = /^[ \t]*!\[\[([^\]\n]+)\]\][ \t]*$/gm
  for (const match of text.matchAll(pattern)) {
    const from = match.index ?? 0
    if (from < frontmatter) continue
    const raw = match[1] ?? ''
    if (inlineMedia(raw) || inCode(state, from + match[0].indexOf('!') + 1)) continue
    candidates.push({ kind: 'embed', from, to: from + match[0].length, text: raw })
  }
  if (text.includes('$$')) {
    for (const match of text.matchAll(/^[ \t]*\$\$([^$]+(?:\$[^$]+)*)\$\$[ \t]*$/gm)) {
      if (match.index < frontmatter || match[1]!.trim().length === 0 || /\n[ \t]*\n/.test(match[1]!) || inCode(state, match.index + match[0].indexOf('$') + 1)) continue
      candidates.push({ kind: 'math', from: match.index, to: match.index + match[0].length, text: match[1]!.trim() })
    }
  }
  // A link alone on its line becomes a card, outside code: a URL in a fenced block is text to copy, not a place to go.
  for (let number = 1; number <= state.doc.lines; number += 1) {
    const line = state.doc.line(number)
    if (line.from < frontmatter || line.length < 12 || line.length > 2100) continue
    const url = bareLinkLine(line.text)
    if (!url) continue
    if (!inCode(state, line.from + (line.text.length - line.text.trimStart().length) + 1)) candidates.push({ kind: 'link', from: line.from, to: line.to, text: url })
  }
  candidates.sort((left, right) => left.from - right.from)
  return candidates
}

function blockWidget(candidate: BlockCandidate): WidgetType {
  switch (candidate.kind) {
    case 'link': return new LinkCardWidget(candidate.text)
    case 'embed': return new EmbedWidget(candidate.text)
    case 'base': return new BaseBlockWidget(candidate.text)
    case 'mermaid': return new MermaidWidget(candidate.text)
    case 'math': return new MathWidget(candidate.text, true)
    default: return new PropertiesWidget(candidate.text, onlyPageOrder(candidate.text))
  }
}

/** Pictures, sounds and films stand where they are written, in a line too. */
function inlineMedia(raw: string): boolean {
  const kind = mediaKind(raw)
  return kind === 'audio' || kind === 'video' || imageEmbedPath(raw) !== null
}

const CODE_NODES = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'CodeText', 'HTMLBlock', 'CommentBlock'])

function inCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (CODE_NODES.has(node.name) || node.name === 'Table') return true
  }
  return false
}

function blockDecorations(state: EditorState, candidates: readonly BlockCandidate[]): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let cursor = -1
  for (const candidate of candidates) {
    if (candidate.from <= cursor || candidate.to <= candidate.from || candidate.to > state.doc.length) continue
    if (revealed(state, candidate.from, candidate.to)) continue
    if (candidate.kind === 'table') {
      builder.add(candidate.to, candidate.to, Decoration.widget({ widget: new TableToolsWidget(candidate.from), block: true, side: 1 }))
      cursor = candidate.to
      continue
    }
    const widget = blockWidget(candidate)
    builder.add(candidate.from, candidate.to, Decoration.replace({ widget, block: true }))
    cursor = candidate.to
  }
  return builder.finish()
}

function buildDecorations(view: EditorView): DecorationSet {
  const spans: Span[] = []
  const state = view.state
  const selection = state.selection.main
  const frontmatter = frontmatterEnd(state)
  const hideProperties = frontmatter !== null && !revealed(state, 0, frontmatter)
  void selection
  const callouts = calloutLineNumbers(state, view)
  for (const range of view.visibleRanges) {
    const skip = hideProperties ? frontmatter ?? 0 : 0
    collectWiki(state, range.from, range.to, skip, spans)
    collectTags(state, range.from, range.to, skip, spans)
    collectHighlights(state, range.from, range.to, skip, spans)
    collectBlockIds(state, range.from, range.to, skip, spans)
    collectCalloutMarks(state, range.from, range.to, skip, spans)
    collectMath(state, range.from, range.to, skip, spans)
    collectFootnotes(state, range.from, range.to, skip, spans)
    collectComments(state, range.from, range.to, skip, spans)
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        // Skip what lies inside the hidden properties block, but never the Document node that holds everything.
        if (hideProperties && frontmatter !== null && node.to <= frontmatter) return false
        if (node.name === 'Table') {
          collectTable(state, node.node, spans)
          return
        }
        const parent = node.node.parent
        if (node.name === 'HeaderMark' && parent?.name.startsWith('ATXHeading')) {
          if (!revealed(state, parent.from, parent.to)) {
            push(spans, node.from, consumeSpace(state, node.to), Decoration.replace({}))
          }
          return
        }
        if (node.name === 'Escape') {
          if (!revealed(state, node.from, node.to)) push(spans, node.from, node.from + 1, Decoration.replace({}))
          return
        }
        if (node.name === 'Image') return collectImage(state, node.node, spans)
        if (node.name === 'Link') collectLink(state, node.node, spans)
        if (node.name === 'URL' && parent?.name !== 'Link' && parent?.name !== 'Image' && parent?.name !== 'LinkReference') {
          const address = state.sliceDoc(node.from, node.to)
          if (/^https?:/i.test(address)) spans.push({ from: node.from, to: node.to, decoration: linkMark(address) })
          return
        }
        if (node.name === 'StrikethroughMark') {
          if (parent && !revealed(state, parent.from, parent.to)) push(spans, node.from, node.to, Decoration.replace({}))
          return
        }
        if (node.name === 'EmphasisMark' && parent && (parent.name === 'Emphasis' || parent.name === 'StrongEmphasis')) {
          if (!revealed(state, parent.from, parent.to)) push(spans, node.from, node.to, Decoration.replace({}))
          return
        }
        if (node.name === 'CodeMark' && parent?.name === 'InlineCode') {
          if (!revealed(state, parent.from, parent.to)) push(spans, node.from, node.to, Decoration.replace({}))
          return
        }
        if ((node.name === 'CodeMark' || node.name === 'CodeInfo') && parent?.name === 'FencedCode') {
          if (!revealed(state, parent.from, parent.to)) push(spans, node.from, node.to, Decoration.replace({}))
          return
        }
        if (node.name === 'QuoteMark') {
          const line = state.doc.lineAt(node.from)
          if (!callouts.has(line.number) && !revealed(state, line.from, line.to)) push(spans, node.from, consumeOneSpace(state, node.to), Decoration.replace({}))
          return
        }
        if (node.name === 'ListMark') {
          const mark = state.sliceDoc(node.from, node.to)
          if ((mark === '-' || mark === '*' || mark === '+') && !revealed(state, node.from, node.to)) {
            push(spans, node.from, node.to, Decoration.replace({ widget: new LabelWidget('•', 'note-bullet') }))
          }
          return
        }
        if (node.name === 'TaskMarker' && !revealed(state, node.from, node.to)) {
          const mark = state.sliceDoc(node.from, node.to)
          push(spans, node.from, node.to, Decoration.replace({ widget: new CheckWidget(mark.includes('x') || mark.includes('X'), node.from) }))
        }
      },
    })
  }
  spans.sort((left, right) => left.from - right.from || left.decoration.startSide - right.decoration.startSide || left.to - right.to)
  const builder = new RangeSetBuilder<Decoration>()
  // Hidden ranges must not overlap each other; marks (cells, tags, link text) may hold hidden ranges inside.
  let cursor = 0
  for (const span of spans) {
    if (span.to <= span.from) continue
    const isMark = Boolean(span.decoration.spec.class)
    if (!isMark && span.from < cursor) continue
    builder.add(span.from, span.to, span.decoration)
    if (!isMark) cursor = span.to
  }
  return builder.finish()
}

function buildLineDecorations(view: EditorView): DecorationSet {
  const spans: LineSpan[] = []
  const state = view.state
  const frontmatter = frontmatterEnd(state) ?? 0
  const callouts = calloutLineNumbers(state, view)
  for (const range of view.visibleRanges) {
    collectCalloutLines(state, range.from, range.to, frontmatter, spans)
    collectQuoteLines(state, range.from, range.to, frontmatter, callouts, spans)
    collectHiddenBlockIdLines(state, range.from, range.to, frontmatter, spans)
    collectTableLines(state, range.from, range.to, spans)
    collectRuleLines(state, range.from, range.to, frontmatter, spans)
  }
  spans.sort((left, right) => left.at - right.at)
  const builder = new RangeSetBuilder<Decoration>()
  let cursor = -1
  for (const span of spans) {
    if (span.at < cursor) continue
    builder.add(span.at, span.at, span.decoration)
    cursor = span.at + 1
  }
  return builder.finish()
}

function collectWiki(
  state: EditorState,
  from: number,
  to: number,
  skipUntil: number,
  spans: Span[],
): void {
  const start = Math.max(from, skipUntil)
  const text = state.sliceDoc(start, to)
  const pattern = /(!?)\[\[([^\]\n]+)\]\]/g
  for (const match of text.matchAll(pattern)) {
    const matchFrom = start + (match.index ?? 0)
    let matchTo = matchFrom + match[0].length
    if (revealed(state, matchFrom, matchTo)) continue
    const raw = match[2] ?? ''
    const pipe = raw.indexOf('|')
    const label = pipe >= 0 ? raw.slice(pipe + 1) : raw
    const embed = match[1] === '!'
    if (embed && inlineMedia(raw)) {
      const line = state.doc.lineAt(matchFrom)
      const after = state.sliceDoc(matchTo, line.to)
      if (/^[ \t]*\.[ \t]*$/.test(after)) matchTo = line.to
      push(spans, matchFrom, matchTo, Decoration.replace({ widget: new MediaWidget(raw) }))
      continue
    }
    if (embed) {
      const line = state.doc.lineAt(matchFrom)
      if (line.text.trim() !== match[0]) push(spans, matchFrom, matchTo, Decoration.replace({ widget: new LabelWidget(label, 'note-embed') }))
      continue
    }
    // Inline, like bold: `[[` and `]]` (and `target|` when there is a label) are hidden, the shown text is the
    // document's own and stays editable in place. The mark carries the target for clicks.
    const textFrom = matchFrom + 2 + (pipe >= 0 ? pipe + 1 : 0)
    const textTo = matchTo - 2
    if (textTo <= textFrom) {
      push(spans, matchFrom, matchTo, Decoration.replace({ widget: new WikiWidget(raw) }))
      continue
    }
    push(spans, matchFrom, textFrom, Decoration.replace({}))
    spans.push({ from: textFrom, to: textTo, decoration: Decoration.mark({ class: 'note-wiki', attributes: { 'data-target': raw, title: raw } }) })
    push(spans, textTo, matchTo, Decoration.replace({}))
  }
}

function linkMark(href: string): Decoration {
  return Decoration.mark({ class: 'note-link', attributes: { 'data-href': href, title: href } })
}

/** `[text](address)`: the text stays, underlined and clickable; the address and its title are hidden. */
function collectLink(state: EditorState, node: SyntaxNode, spans: Span[]): void {
  const url = node.getChild('URL')
  const marks = node.getChildren('LinkMark')
  if (!url || marks.length < 2 || revealed(state, node.from, node.to)) return
  const href = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '')
  if (marks[1]!.from > marks[0]!.to) spans.push({ from: marks[0]!.to, to: marks[1]!.from, decoration: linkMark(href) })
  push(spans, node.from, marks[0]!.to, Decoration.replace({}))
  push(spans, marks[1]!.from, node.to, Decoration.replace({}))
}

/** `![caption|300](address)`: the picture itself. Answers whether to look inside the node. */
function collectImage(state: EditorState, node: SyntaxNode, spans: Span[]): boolean {
  const url = node.getChild('URL')
  const marks = node.getChildren('LinkMark')
  if (!url || marks.length < 2 || revealed(state, node.from, node.to)) return false
  const address = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '')
  const caption = state.sliceDoc(marks[0]!.to, marks[1]!.from)
  const size = /(?:^|\|)\s*(\d+(?:x\d+)?)\s*$/.exec(caption)?.[1]
  const target = /^https?:/i.test(address) ? address : plainAddress(address)
  push(spans, node.from, node.to, Decoration.replace({ widget: new MediaWidget(size ? `${target}|${size}` : target, size ? '' : caption) }))
  return false
}

/** The lines on screen with their numbers, but those in the hidden properties and in code. */
function* textLines(state: EditorState, from: number, to: number, skipUntil: number): Generator<{ from: number; to: number; text: string }> {
  const end = state.doc.lineAt(to).number
  for (let number = state.doc.lineAt(from).number; number <= end; number += 1) {
    const line = state.doc.line(number)
    if (line.from >= skipUntil && line.length > 0) yield line
  }
}

/** `$x^2$` in a line; `$$…$$` on lines of its own is a block (findBlockCandidates). */
function collectMath(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  for (const line of textLines(state, from, to, skipUntil)) {
    if (!line.text.includes('$')) continue
    for (const match of line.text.matchAll(/(?<!\\)\$\$([^$]+?)\$\$|(?<![\\$])\$(?![\s$])((?:\\.|[^$\\])+?)(?<!\s)\$(?![\d$])/g)) {
      const start = line.from + match.index
      const stop = start + match[0].length
      const display = match[1] !== undefined
      if (revealed(state, start, stop) || insideInlineCode(state, start + 1) || (display && line.text.trim() === match[0])) continue
      push(spans, start, stop, Decoration.replace({ widget: new MathWidget((match[1] ?? match[2] ?? '').trim(), false) }))
    }
  }
}

function insideInlineCode(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name) || node.name === 'URL') return true
  }
  return false
}

const FOOTNOTE_TEXT = /^\[\^([^\]\s]+)\]:[ \t]*/

/** `[^1]` as a raised number, the same at the start of the footnote's text; `^[a note in place]` small and raised. */
function collectFootnotes(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  for (const line of textLines(state, from, to, skipUntil)) {
    if (!line.text.includes('^')) continue
    const written = FOOTNOTE_TEXT.test(line.text)
    for (const match of line.text.matchAll(/\[\^([^\]\s]+)\](:[ \t]*)?|\^\[([^\]]+)\]/g)) {
      const start = line.from + match.index
      const stop = start + match[0].length
      if (revealed(state, line.from, line.to) || insideInlineCode(state, start + 1)) continue
      const id = match[1]
      const mark = Decoration.mark({ class: 'note-footnote', attributes: id === undefined ? {} : { 'data-id': id, title: footnoteText(state, id) } })
      if (id === undefined) {
        push(spans, start, start + 2, Decoration.replace({}))
        spans.push({ from: start + 2, to: stop - 1, decoration: mark })
        push(spans, stop - 1, stop, Decoration.replace({}))
        continue
      }
      const name = start + 2
      push(spans, start, name, Decoration.replace({}))
      spans.push({ from: name, to: name + id.length, decoration: mark })
      const tail = written && match.index === 0 && match[2] ? 2 : 1
      push(spans, name + id.length, name + id.length + tail, Decoration.replace({}))
    }
  }
}

function footnoteText(state: EditorState, id: string): string {
  const text = state.doc.toString()
  const at = text.indexOf(`\n[^${id}]:`)
  return at < 0 ? '' : text.slice(at + id.length + 5, text.indexOf('\n', at + 1) < 0 ? undefined : text.indexOf('\n', at + 1)).trim()
}

/** From a number in the text to the footnote, and from the footnote back to its first number. */
function jumpToFootnote(view: EditorView, id: string, pos: number): boolean {
  const text = view.state.doc.toString()
  const mark = `[^${id}]`
  const from = view.state.doc.lineAt(pos)
  const back = from.text.startsWith(`${mark}:`)
  for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) {
    const written = view.state.doc.lineAt(at).from === at && text[at + mark.length] === ':'
    if (written === back) continue
    view.focus()
    view.dispatch({ selection: { anchor: at + mark.length + (back ? 0 : 1) }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
    return true
  }
  return false
}

const commentMark = Decoration.mark({ class: 'note-comment' })
const commentCache = new WeakMap<Text, Array<{ from: number; to: number }>>()

/** Where `%%…%%` stands, over as many lines as it takes. */
function commentRanges(doc: Text): Array<{ from: number; to: number }> {
  const known = commentCache.get(doc)
  if (known) return known
  const ranges: Array<{ from: number; to: number }> = []
  const text = doc.toString()
  if (text.includes('%%')) {
    for (const match of text.matchAll(/%%[\s\S]*?%%/g)) ranges.push({ from: match.index, to: match.index + match[0].length })
  }
  commentCache.set(doc, ranges)
  return ranges
}

/** A comment is for the person writing: it stays in sight, faint, and is left out where the note is shown elsewhere. */
function collectComments(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  for (const range of commentRanges(state.doc)) {
    if (range.to < Math.max(from, skipUntil) || range.from > to || range.from < skipUntil || insideInlineCode(state, range.from + 1)) continue
    for (const line of textLines(state, range.from, range.to, skipUntil)) {
      const start = Math.max(line.from, range.from)
      const stop = Math.min(line.to, range.to)
      if (stop > start) spans.push({ from: start, to: stop, decoration: commentMark })
    }
  }
}

/** `#tag` in text reads as a chip; the text stays editable under it. Headings and code are left alone. */
function collectTags(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  let lineNumber = state.doc.lineAt(Math.max(from, skipUntil)).number
  const end = state.doc.lineAt(Math.max(from, to - 1)).number
  while (lineNumber <= end) {
    const line = state.doc.line(lineNumber)
    lineNumber += 1
    if (line.from < skipUntil || /^#{1,6}\s/.test(line.text) || /^\s*(```|~~~)/.test(line.text)) continue
    for (const match of line.text.matchAll(/(^|[\s(\[{"'«])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu)) {
      const raw = match[2] ?? ''
      if (!normalizeTag(raw)) continue
      const start = line.from + (match.index ?? 0) + (match[1] ?? '').length
      const stop = start + 1 + raw.length
      const node = syntaxTree(state).resolveInner(start, 1)
      if (node.name === 'InlineCode' || node.name === 'CodeText' || node.name === 'FencedCode' || node.name === 'URL' || node.name === 'Link') continue
      spans.push({ from: start, to: stop, decoration: tagMark })
    }
  }
}

const highlightMark = Decoration.mark({ class: 'note-mark' })

/** `==text==` reads as marked text; the marks themselves show only when the line's source is shown. */
function collectHighlights(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  let lineNumber = state.doc.lineAt(from).number
  const end = state.doc.lineAt(to).number
  while (lineNumber <= end) {
    const line = state.doc.line(lineNumber)
    lineNumber += 1
    if (line.from < skipUntil || !line.text.includes('==') || /^\s*(```|~~~)/.test(line.text)) continue
    for (const match of line.text.matchAll(/(?<!=)==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/g)) {
      const start = line.from + (match.index ?? 0)
      const stop = start + match[0].length
      const node = syntaxTree(state).resolveInner(start + 2, 1)
      if (node.name === 'InlineCode' || node.name === 'CodeText' || node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'URL') continue
      spans.push({ from: start + 2, to: stop - 2, decoration: highlightMark })
      if (revealed(state, line.from, line.to)) continue
      push(spans, start, start + 2, Decoration.replace({}))
      push(spans, stop - 2, stop, Decoration.replace({}))
    }
  }
}

const cellMark = Decoration.mark({ class: 'note-cell' })
const headCellMark = Decoration.mark({ class: 'note-cell note-cell-head' })

/**
 * A table edits in place: every `|` is hidden, each cell's text is a table cell, the delimiter row is hidden.
 * Consecutive rows styled `display: table-row` share one anonymous table box, so the columns line up.
 */
function collectTable(state: EditorState, table: SyntaxNode, spans: Span[]): void {
  const first = state.doc.lineAt(table.from)
  const lastLine = state.doc.lineAt(table.to)
  const last = lastLine.from === table.to && table.to > table.from ? state.doc.lineAt(table.to - 1) : lastLine
  if (revealed(state, first.from, last.to)) return
  let rowIndex = 0
  for (let number = first.number; number <= last.number; number += 1) {
    const line = state.doc.line(number)
    if (line.text.trim().length === 0) continue
    rowIndex += 1
    if (rowIndex === 2) continue
    for (const cell of splitCells(line.text)) {
      if (cell.pipeFrom !== null) push(spans, line.from + cell.pipeFrom, line.from + cell.pipeFrom + 1, Decoration.replace({}))
      if (cell.to > cell.from) spans.push({ from: line.from + cell.from, to: line.from + cell.to, decoration: rowIndex === 1 ? headCellMark : cellMark })
    }
    const trailing = /\|\s*$/.exec(line.text)
    if (trailing) push(spans, line.from + (trailing.index ?? 0), line.to, Decoration.replace({}))
  }
}

/** `---` or `***` on a line of its own draws as a rule; the marks come back when the line is revealed. */
function collectRuleLines(state: EditorState, from: number, to: number, skipUntil: number, spans: LineSpan[]): void {
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'HorizontalRule') return node.name === 'Document' || node.name === 'Blockquote' || node.name === 'ListItem' || node.name === 'BulletList' || node.name === 'OrderedList'
      const line = state.doc.lineAt(node.from)
      if (line.from < skipUntil || revealed(state, line.from, line.to)) return false
      spans.push({ at: line.from, decoration: Decoration.line({ class: 'cm-rule' }) })
      return false
    },
  })
}

function collectTableLines(state: EditorState, from: number, to: number, spans: LineSpan[]): void {
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'Table') return node.name === 'Document'
      const first = state.doc.lineAt(node.from)
      const lastLine = state.doc.lineAt(node.to)
      const last = lastLine.from === node.to && node.to > node.from ? state.doc.lineAt(node.to - 1) : lastLine
      if (revealed(state, first.from, last.to)) return false
      let rowIndex = 0
      for (let number = first.number; number <= last.number; number += 1) {
        const line = state.doc.line(number)
        if (line.text.trim().length === 0) continue
        rowIndex += 1
        const classes = rowIndex === 2 ? 'cm-table-delim' : rowIndex === 1 ? 'cm-table-row cm-table-head' : 'cm-table-row'
        spans.push({ at: line.from, decoration: Decoration.line({ class: classes }) })
      }
      return false
    },
  })
}

/** Tab in a table moves to the next cell, Shift-Tab to the previous; outside a table they are left to others. */
function moveCell(forward: boolean) {
  return (view: EditorView): boolean => {
    const pos = view.state.selection.main.head
    let inTable: SyntaxNode | null = syntaxTree(view.state).resolveInner(pos, forward ? 1 : -1)
    while (inTable && inTable.name !== 'Table') inTable = inTable.parent
    if (!inTable) return false
    const text = view.state.sliceDoc(inTable.from, inTable.to)
    const stops: number[] = []
    for (let index = 0; index < text.length; index += 1) {
      if (text[index] === '|' && text[index - 1] !== '\\') {
        const stop = inTable.from + index + 1
        const line = view.state.doc.lineAt(stop)
        // The pipe that closes a row is not a cell: nothing but spaces follows it.
        if (stop <= line.to && line.text.slice(stop - line.from).trim().length > 0) stops.push(stop)
      }
    }
    const target = forward ? stops.find((stop) => stop > pos) : [...stops].reverse().find((stop) => stop < pos - 1)
    if (target === undefined) return forward ? insertRow(view, inTable, view.state.doc.lineAt(inTable.to - 1).from) : false
    const line = view.state.doc.lineAt(target)
    const rest = line.text.slice(target - line.from)
    const skip = /^\s*/.exec(rest)?.[0].length ?? 0
    view.dispatch({ selection: { anchor: rest.trim().length === 0 ? target : target + skip }, scrollIntoView: true })
    return true
  }
}

/** The table around `pos`, or null. */
function tableAt(state: EditorState, pos: number): SyntaxNode | null {
  let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1)
  while (node && node.name !== 'Table') node = node.parent
  if (!node) {
    node = syntaxTree(state).resolveInner(pos, 1)
    while (node && node.name !== 'Table') node = node.parent
  }
  return node
}

/** The table's own lines: the node may end at the start of the next line. */
function tableRange(state: EditorState, table: SyntaxNode): { from: number; to: number } {
  const first = state.doc.lineAt(table.from)
  const lastLine = state.doc.lineAt(table.to)
  const last = lastLine.from === table.to && table.to > table.from ? state.doc.lineAt(table.to - 1) : lastLine
  return { from: first.from, to: last.to }
}

/** A new empty row under the line at `linePos`; the cursor lands in its first cell. */
function insertRow(view: EditorView, table: SyntaxNode, linePos: number): boolean {
  const range = tableRange(view.state, table)
  const text = view.state.sliceDoc(range.from, range.to)
  const result = addRow(text, lineIndexAt(text, linePos - range.from))
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: result.text },
    selection: { anchor: range.from + result.cursor },
    scrollIntoView: true,
    userEvent: 'input',
  })
  return true
}

/** Enter inside a table adds a row under the cursor's row instead of breaking the row. */
function insertRowAtCursor(view: EditorView): boolean {
  const pos = view.state.selection.main.head
  const table = tableAt(view.state, pos)
  if (!table) return false
  const range = tableRange(view.state, table)
  if (pos < range.from || pos > range.to) return false
  return insertRow(view, table, view.state.doc.lineAt(pos).from)
}

/** A new empty column at the right; the cursor lands in its header cell. */
function insertColumn(view: EditorView, table: SyntaxNode): void {
  const range = tableRange(view.state, table)
  const text = view.state.sliceDoc(range.from, range.to)
  const result = addColumn(text)
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: result.text },
    selection: { anchor: range.from + result.cursor },
    scrollIntoView: true,
    userEvent: 'input',
  })
  view.focus()
}

/** Two quiet buttons under a table: a row, a column. They find the table again at click time. */
class TableToolsWidget extends WidgetType {
  constructor(private readonly tableFrom: number) {
    super()
  }

  eq(other: TableToolsWidget): boolean {
    return other.tableFrom === this.tableFrom
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div')
    box.className = 'table-tools'
    box.dataset.testid = 'table-tools'
    box.setAttribute('contenteditable', 'false')
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'table-tool'
    row.dataset.testid = 'table-add-row'
    row.title = 'Add a row'
    row.textContent = '+ Row'
    const column = document.createElement('button')
    column.type = 'button'
    column.className = 'table-tool'
    column.dataset.testid = 'table-add-column'
    column.title = 'Add a column'
    column.textContent = '+ Column'
    const find = (): SyntaxNode | null => tableAt(view.state, Math.min(this.tableFrom, view.state.doc.length))
    row.addEventListener('mousedown', (event) => event.preventDefault())
    column.addEventListener('mousedown', (event) => event.preventDefault())
    row.addEventListener('click', () => {
      const table = find()
      if (table) {
        insertRow(view, table, tableRange(view.state, table).to)
        view.focus()
      }
    })
    column.addEventListener('click', () => {
      const table = find()
      if (table) insertColumn(view, table)
    })
    box.append(row, column)
    return box
  }

  ignoreEvent(): boolean {
    return true
  }
}

function collectBlockIds(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  let lineNumber = state.doc.lineAt(Math.max(from, skipUntil)).number
  const end = state.doc.lineAt(Math.max(from, to - 1)).number
  while (lineNumber <= end) {
    const line = state.doc.line(lineNumber)
    lineNumber += 1
    if (line.from < skipUntil) continue
    if (revealed(state, line.from, line.to)) continue
    if (/^\s*\^[A-Za-z0-9-]+\s*$/.test(line.text)) continue
    const match = /[ \t]+\^[A-Za-z0-9-]+\s*$/.exec(line.text)
    if (!match) continue
    const idFrom = line.from + (match.index ?? 0)
    push(spans, idFrom, line.to, Decoration.replace({}))
  }
}

const CALLOUT_START = /^((?:>[ \t]?)*>[ \t]*)\[!([^\]|\n]+)(?:\|[^\]\n]*)?\]([+-]?)([ \t]*)(.*)$/

function collectCalloutMarks(state: EditorState, from: number, to: number, skipUntil: number, spans: Span[]): void {
  for (const block of calloutBlocks(state, from, to)) {
    for (const [index, lineNumber] of block.lines.entries()) {
      const line = state.doc.line(lineNumber)
      if (line.to < skipUntil || line.from < skipUntil) continue
      if (revealed(state, line.from, line.to)) continue
      const start = CALLOUT_START.exec(line.text)
      if (start) {
        const title = start[5] ?? ''
        const prefix = line.text.length - title.length
        if (index === 0 && block.fold) push(spans, line.from, line.from + 1, Decoration.replace({ widget: new FoldWidget(line.from, block.closed) }))
        push(spans, line.from + (index === 0 && block.fold ? 1 : 0), line.from + prefix, Decoration.replace(
          title.trim().length === 0
            ? { widget: new LabelWidget(calloutLabel(start[2] ?? 'note'), 'note-callout-title') }
            : {},
        ))
        continue
      }
      const mark = /^(?:>[ \t]?)+/.exec(line.text)
      if (mark) push(spans, line.from, line.from + mark[0].length, Decoration.replace({}))
    }
  }
}

function collectCalloutLines(state: EditorState, from: number, to: number, skipUntil: number, spans: LineSpan[]): void {
  for (const block of calloutBlocks(state, from, to)) {
    block.lines.forEach((lineNumber, index) => {
      const line = state.doc.line(lineNumber)
      if (line.from < skipUntil) return
      if (index > 0 && block.closed) {
        spans.push({ at: line.from, decoration: Decoration.line({ class: 'cm-callout-hidden' }) })
        return
      }
      if (revealed(state, line.from, line.to)) return
      const classes = ['cm-callout', `cm-callout-${calloutTone(block.kind)}`]
      if (index === 0) classes.push('cm-callout-first')
      if (index === block.lines.length - 1 || block.closed) classes.push('cm-callout-last')
      if (index > 0 && CALLOUT_START.test(line.text)) classes.push('cm-callout-inner')
      spans.push({
        at: line.from,
        decoration: Decoration.line({ class: classes.join(' '), attributes: { 'data-callout': block.kind } }),
      })
    })
  }
}

/** The lines that belong to a callout; the rest of the `>` lines are plain quotes. */
function calloutLineNumbers(state: EditorState, view: EditorView): Set<number> {
  const numbers = new Set<number>()
  for (const range of view.visibleRanges) for (const block of calloutBlocks(state, range.from, range.to)) for (const line of block.lines) numbers.add(line)
  return numbers
}

/** A plain `>` quote draws as a line down its side; the marks come back when the line is revealed. */
function collectQuoteLines(state: EditorState, from: number, to: number, skipUntil: number, callouts: ReadonlySet<number>, spans: LineSpan[]): void {
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'Blockquote') return node.name === 'Document' || node.name === 'ListItem' || node.name === 'BulletList' || node.name === 'OrderedList'
      const last = state.doc.lineAt(node.to).number
      for (let number = state.doc.lineAt(node.from).number; number <= last; number += 1) {
        const line = state.doc.line(number)
        if (line.from < skipUntil || callouts.has(number) || revealed(state, line.from, line.to)) continue
        spans.push({ at: line.from, decoration: Decoration.line({ class: 'cm-quote' }) })
      }
      return false
    },
  })
}

function collectHiddenBlockIdLines(state: EditorState, from: number, to: number, skipUntil: number, spans: LineSpan[]): void {
  let lineNumber = state.doc.lineAt(Math.max(from, skipUntil)).number
  const end = state.doc.lineAt(Math.max(from, to - 1)).number
  while (lineNumber <= end) {
    const line = state.doc.line(lineNumber)
    lineNumber += 1
    if (line.from < skipUntil) continue
    if (!/^\s*\^[A-Za-z0-9-]+\s*$/.test(line.text)) continue
    if (revealed(state, line.from, line.to)) continue
    spans.push({ at: line.from, decoration: Decoration.line({ class: 'cm-block-id-line' }) })
  }
}

interface CalloutBlock {
  kind: string
  lines: number[]
  /** Whether it has a sign to open and close it, and whether it is closed now. */
  fold: boolean
  closed: boolean
}

function calloutBlocks(state: EditorState, from: number, to: number): CalloutBlock[] {
  const blocks: CalloutBlock[] = []
  let lineNumber = state.doc.lineAt(from).number
  while (lineNumber > 1 && state.doc.line(lineNumber - 1).text.startsWith('>')) lineNumber -= 1
  const last = state.doc.lineAt(Math.max(from, to - 1)).number
  while (lineNumber <= state.doc.lines) {
    const line = state.doc.line(lineNumber)
    if (line.from > to && lineNumber > last) break
    const start = CALLOUT_START.exec(line.text)
    if (!start) {
      lineNumber += 1
      continue
    }
    const lines = [lineNumber]
    lineNumber += 1
    while (lineNumber <= state.doc.lines && state.doc.line(lineNumber).text.startsWith('>')) {
      lines.push(lineNumber)
      lineNumber += 1
    }
    const end = state.doc.line(lines[lines.length - 1]!).to
    const { main } = state.selection
    const reveal = state.field(revealField, false) ?? null
    const fold = start[3] !== '' && lines.length > 1
    const closed = fold
      && (start[3] === '-') !== (state.field(foldField, false) ?? []).includes(line.from)
      // Never closed over the cursor, a selection, or a source being edited.
      && !(main.to > line.to && main.from <= end)
      && !(reveal && intersects(reveal.from, reveal.to, line.from, end))
    blocks.push({ kind: (start[2] ?? 'note').trim().toLowerCase(), lines, fold, closed })
  }
  return blocks
}

function frontmatterEnd(state: EditorState): number | null {
  if (state.doc.lines < 2 || state.doc.line(1).text.trim() !== '---') return null
  for (let line = 2; line <= state.doc.lines; line += 1) {
    if (state.doc.line(line).text.trim() === '---') return state.doc.line(line).to
  }
  return null
}

/** The one space that belongs to a `>`; the rest is the text's own indent. */
function consumeOneSpace(state: EditorState, to: number): number {
  return state.sliceDoc(to, to + 1) === ' ' ? to + 1 : to
}

function consumeSpace(state: EditorState, to: number): number {
  let end = to
  while (end < state.doc.length) {
    const char = state.sliceDoc(end, end + 1)
    if (char !== ' ' && char !== '\t') break
    end += 1
  }
  return end
}

function revealed(state: EditorState, from: number, to: number): boolean {
  const reveal = state.field(revealField, false) ?? null
  return reveal !== null && intersects(reveal.from, reveal.to, from, to)
}

function intersects(anchor: number, head: number, from: number, to: number): boolean {
  const start = Math.min(anchor, head)
  const end = Math.max(anchor, head)
  return start <= to && end >= from
}

function push(spans: Span[], from: number, to: number, decoration: Decoration): void {
  if (to > from) spans.push({ from, to, decoration })
}
