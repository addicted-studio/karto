import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState, type Extension } from '@codemirror/state'

export function lineSeparatorOf(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n'
}

export function noteLanguage(): Extension {
  return markdown({ base: markdownLanguage })
}

export function createNoteEditorState(text: string, extra: readonly Extension[] = []): EditorState {
  const separator = lineSeparatorOf(text)
  return EditorState.create({
    doc: text,
    extensions: [noteLanguage(), ...(separator === '\r\n' ? [EditorState.lineSeparator.of('\r\n')] : []), ...extra],
  })
}
