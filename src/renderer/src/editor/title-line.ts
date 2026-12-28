import { EditorSelection, EditorState, Prec, StateEffect, StateField, type Extension } from '@codemirror/state'
import { Decoration, EditorView, keymap } from '@codemirror/view'
import { titleLine, type TitleLine } from '../../../domain/title-line'

const retitle = StateEffect.define<string>()

interface Hidden {
  title: string
  line: TitleLine | null
}

/**
 * Decided when the note opens and only given up after that: a heading typed now never vanishes under the cursor,
 * and one that stops matching comes back into sight.
 */
const hiddenTitle = StateField.define<Hidden>({
  create: () => ({ title: '', line: null }),
  update(value, transaction) {
    let title = value.title
    for (const effect of transaction.effects) if (effect.is(retitle)) title = effect.value
    if (!value.line || (!transaction.docChanged && title === value.title)) return value
    return { title, line: titleLine(transaction.state.doc.toString(), title) }
  },
  provide: (field) => EditorView.decorations.from(field, ({ line }) => (line ? Decoration.set(Decoration.replace({ block: true }).range(line.from, line.to)) : Decoration.none)),
})

/** The cursor starts under the hidden heading, never in it or before it. A selection over it is left alone. */
const cursorBelow = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.selection && !transaction.docChanged) return transaction
  const { line } = transaction.state.field(hiddenTitle)
  const { main } = transaction.newSelection
  if (!line || !main.empty || main.head < line.from || main.head > line.to) return transaction
  return [transaction, { selection: EditorSelection.cursor(line.to + 1), sequential: true }]
})

/** Backspace on the first line in sight would pull it into the heading nobody sees. */
const keepBreak = Prec.highest(keymap.of([{
  key: 'Backspace',
  run: (view) => {
    const { line } = view.state.field(hiddenTitle)
    const { main } = view.state.selection
    return line !== null && main.empty && main.head === line.to + 1
  },
}]))

/** Hides the heading that repeats `title`, the name shown above the text. */
export function hideTitleLine(text: string, title: string): Extension {
  return [hiddenTitle.init(() => ({ title, line: titleLine(text, title) })), cursorBelow, keepBreak]
}

/** Where the text in sight begins. */
export function firstShown(state: EditorState): number {
  const line = state.field(hiddenTitle, false)?.line
  return line ? line.to + 1 : 0
}

/** The note takes a new name, and the heading that said the old one says the new one. Returns a way back, or null when there is no such heading. */
export function renameTitleLine(view: EditorView, title: string): (() => void) | null {
  const hidden = view.state.field(hiddenTitle, false)
  if (!hidden?.line) return null
  const { textFrom, textTo } = hidden.line
  const before = view.state.sliceDoc(textFrom, textTo)
  view.dispatch({ changes: { from: textFrom, to: textTo, insert: title }, effects: retitle.of(title) })
  return () => {
    const now = view.state.field(hiddenTitle).line
    if (now) view.dispatch({ changes: { from: now.textFrom, to: now.textTo, insert: before }, effects: retitle.of(hidden.title) })
  }
}
