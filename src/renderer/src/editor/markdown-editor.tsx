import { useEffect, useRef } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView, keymap } from '@codemirror/view'
import { markdownKeymap } from '@codemirror/lang-markdown'
import { tags } from '@lezer/highlight'
import { createNoteEditorState } from '../../../domain/editor-document'
import { livePreview, noteLinkFacet } from './live-preview'
import { formatToolbar } from './format-toolbar'
import { slashMenu } from './slash-menu'

const noteHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', wordSpacing: '0.12em', fontSize: '1.85em', fontWeight: '600', lineHeight: '1.25' },
  { tag: tags.heading2, fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', wordSpacing: '0.12em', fontSize: '1.45em', fontWeight: '600', lineHeight: '1.3' },
  { tag: tags.heading3, fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', wordSpacing: '0.12em', fontSize: '1.2em', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '650' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.monospace, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', backgroundColor: 'var(--code-bg)' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--link)' },
  { tag: tags.url, color: 'var(--faint)' },
])

export function MarkdownEditor(props: {
  text: string
  notePath?: string
  source?: boolean
  className?: string
  testId?: string
  contentTestId?: string
  onChange: (text: string) => void
  onBlur?: () => void
  onView?: (view: EditorView | null) => void
  onOpenLink?: (target: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const onChange = useRef(props.onChange)
  const onBlur = useRef(props.onBlur)
  const onView = useRef(props.onView)
  onChange.current = props.onChange
  onBlur.current = props.onBlur
  onView.current = props.onView
  useEffect(() => {
    const parent = host.current
    if (!parent) return
    const source = props.source === true
    const view = new EditorView({
      parent,
      state: createNoteEditorState(props.text, [
        history(),
        keymap.of([...historyKeymap, ...markdownKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'data-testid': props.contentTestId ?? 'note-text' }),
        // A crashed extension is otherwise reported through window.onerror only; say so in the console.
        EditorView.exceptionSink.of((error) => console.error('Editor extension failed:', error)),
        syntaxHighlighting(noteHighlight),
        ...(source ? [] : [livePreview(props.notePath ?? ''), slashMenu(), formatToolbar()]),
        ...(props.onOpenLink ? [noteLinkFacet.of(props.onOpenLink)] : []),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          onChange.current(update.state.sliceDoc())
        }),
        EditorView.domEventHandlers({
          blur: () => {
            onBlur.current?.()
            return false
          },
          mousedown: (event, editor) => {
            const target = event.target
            if (!(target instanceof HTMLElement)) return false
            if (target.classList.contains('cm-scroller')) {
              const end = editor.state.doc.length
              editor.focus()
              editor.dispatch({ selection: { anchor: end, head: end } })
              event.preventDefault()
              return true
            }
            if (target.classList.contains('cm-content')) {
              const pos = editor.posAtCoords({ x: event.clientX, y: event.clientY })
              if (pos == null) {
                const end = editor.state.doc.length
                editor.focus()
                editor.dispatch({ selection: { anchor: end, head: end } })
                return true
              }
            }
            return false
          },
        }),
      ]),
    })
    onView.current?.(view)
    return () => {
      onView.current?.(null)
      view.destroy()
    }
  }, [])
  return <div ref={host} className={props.className ?? (props.source ? 'note-source-editor' : 'note-editor')} data-testid={props.testId ?? 'note-editor'} />
}
