import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView, keymap } from '@codemirror/view'
import { markdownKeymap } from '@codemirror/lang-markdown'
import { tags } from '@lezer/highlight'
import { AUTOSAVE_QUIET_MS, autosaveCommitted, autosaveDue, autosaveEdit, autosaveFlush, autosaveOpen, type AutosaveClock } from '../../../domain/autosave'
import { createNoteEditorState } from '../../../domain/editor-document'
import { entryLabel } from '../../../shared/note-label'
import type { NoteResult, NoteVersionInfo, NoteWriteResult } from '../../../shared/ipc'
import type { RevisionStamp } from '../../../shared/tasks'
import { firstShown, hideTitleLine, renameTitleLine } from './title-line'
import { livePreview, noteLinkFacet, tagSearchFacet } from './live-preview'
import { MediaView } from './rich'
import { imageEmbedPath, mediaKind } from '../../../shared/images'
import { formatToolbar } from './format-toolbar'
import { headingLine } from '../../../domain/wiki-link'
import { noteOutline } from '../../../domain/outline'
import { pageInsideFacet, slashMenu } from './slash-menu'
import { folderOf, freeName, pageCount, type PageNode } from '../../../domain/pages'
import { NoteIcon } from '../shell/icons'
import { SideBySide } from './compare'
import { holdDraft } from '../shell/unsaved'
import { ShareButton } from '../share/ShareButton'

type NoteStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'restored'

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

const writingText = { current: '' }

/** What a note that is a page in a project shows besides its text. */
export interface PageView {
  /** From the project's own page down to this one. */
  trail: PageNode[]
  onOpen: (page: PageNode) => void
  /** A new page inside this one, opened at once; `name` when the text already links it by that name. */
  onAdd: (name?: string) => Promise<void>
  /** A folder that has no note yet: its note is made, empty, for the first words. */
  onStart: () => Promise<void>
  /** A page just made: its title is selected, ready to type over. */
  fresh: boolean
}

export function NoteScreen(props: {
  path: string
  note: NoteResult | null
  incoming: NoteResult | null
  onNote: (note: NoteResult) => void
  onDraft: (text: string | null) => void
  onIncomingClear: () => void
  onRenamed: (note: NoteResult, from: string) => void | Promise<void>
  onOpenLink?: (target: string) => void
  /** A `#tag` clicked in the text: a tag search. */
  onTag?: (tag: string) => void
  onGraph?: (relativePath: string) => void
  /** A heading to scroll to once the note is open, from a `[[note#Heading]]` link. */
  heading?: string | null
  /** Set when the note is a page in a project. */
  page?: PageView | null
  /** A folder in the path above the note was clicked. */
  onOpenFolder?: (relativePath: string) => void
}) {
  const [source, setSource] = useState(false)
  const [epoch, setEpoch] = useState(0)
  const [banner, setBanner] = useState<string | null>(null)
  const [conflict, setConflict] = useState<NonNullable<NoteWriteResult['conflict']> | null>(null)
  const [status, setStatus] = useState<NoteStatus>('idle')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [versions, setVersions] = useState<NoteVersionInfo[]>([])
  const [selectedVersion, setSelectedVersion] = useState<string | null>(null)
  const [versionText, setVersionText] = useState<string | null>(null)
  const [title, setTitle] = useState(titleFor(props.path))
  const [menuOpen, setMenuOpen] = useState(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const outlineRef = useRef<HTMLDivElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const note = props.note
  const clock = useRef<AutosaveClock>(autosaveOpen(''))
  const revisionRef = useRef<RevisionStamp | null>(note?.revision ?? null)
  const pathRef = useRef(props.path)
  const timerRef = useRef<number | null>(null)
  const saveChain = useRef(Promise.resolve())
  const blocked = useRef(false)
  /** The new name on its way to the file. */
  const renaming = useRef<Promise<void> | null>(null)
  const editorRef = useRef<EditorView | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const dirty = draft !== null
  const page = props.page ?? null
  const here = page ? page.trail[page.trail.length - 1] ?? null : null
  const isRoot = page !== null && page.trail.length === 1
  const titleRef = useRef<HTMLInputElement>(null)
  const pageRef = useRef(page)
  pageRef.current = page
  const incoming = props.incoming && props.incoming.ok && props.incoming.text !== null && props.incoming.text !== (draft ?? note?.text) ? props.incoming : null

  useEffect(() => {
    props.onDraft(draft)
  }, [draft, props.onDraft])

  useEffect(() => {
    pathRef.current = props.path
    clock.current = autosaveOpen('')
    setDraft(null)
    setSource(false)
    setTitle(titleFor(props.path))
    setBanner(null)
    setConflict(null)
    setStatus('idle')
    setHistoryOpen(false)
    setVersions([])
    setSelectedVersion(null)
    setVersionText(null)
    setMenuOpen(false)
    blocked.current = false
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      const body = autosaveFlush(clock.current)
      const expected = revisionRef.current
      const savedPath = pathRef.current
      if (!body || !expected || !window.flow || blocked.current) return
      void window.flow.saveNote({ relativePath: savedPath, text: body, expected })
    }
  }, [props.path])

  useEffect(() => {
    const loaded = props.note
    if (!loaded?.ok || loaded.text === null || loaded.relativePath !== props.path) return
    if (loaded.revision) revisionRef.current = loaded.revision
    if (clock.current.pending !== null || blocked.current) return
    if (loaded.text === writingText.current && clock.current.saved === loaded.text) return
    writingText.current = loaded.text
    clock.current = autosaveOpen(loaded.text)
    if (editorRef.current) setEpoch((value) => value + 1)
  }, [props.path, props.note])

  useEffect(() => {
    if (!page?.fresh || !note?.ok || note.relativePath !== props.path) return
    // After the editor below has mounted, so nothing takes the focus or the selection back.
    const frame = window.requestAnimationFrame(() => {
      const input = titleRef.current
      if (!input) return
      input.focus()
      input.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [props.path, page?.fresh, note?.ok, note?.relativePath])

  useEffect(() => {
    if (!incoming || !revisionRef.current || draft === null || !window.flow) return
    blocked.current = true
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    setStatus('conflict')
    void window.flow.holdNoteConflict({
      relativePath: props.path,
      text: draft,
      expected: revisionRef.current,
    })
  }, [incoming?.revision?.sha256, draft])

  // The shell writes what is typed here before it shows another screen, and stays when that did not work.
  const holder = useRef({ flush: () => Promise.resolve(), discard: () => undefined as void })
  holder.current = {
    flush: async () => {
      await renaming.current
      await flushNow()
    },
    discard: () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
      clock.current = autosaveOpen(clock.current.saved)
    },
  }
  useEffect(() => holdDraft({
    dirty: () => renaming.current !== null || autosaveFlush(clock.current) !== null,
    flush: () => holder.current.flush(),
    discard: () => holder.current.discard(),
    moved: (mapped) => { pathRef.current = mapped(pathRef.current) },
  }), [])

  useEffect(() => {
    if (!menuOpen) return
    const onPointer = (event: globalThis.MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [menuOpen])

  useEffect(() => {
    if (!outlineOpen) return
    const onPointer = (event: globalThis.MouseEvent): void => {
      if (!outlineRef.current?.contains(event.target as Node)) setOutlineOpen(false)
    }
    document.addEventListener('mousedown', onPointer)
    return () => document.removeEventListener('mousedown', onPointer)
  }, [outlineOpen])

  function schedule(): void {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      const due = autosaveDue(clock.current, Date.now())
      if (due && !blocked.current) void flushNow()
    }, AUTOSAVE_QUIET_MS)
  }

  function onEdit(value: string): void {
    clock.current = autosaveEdit(clock.current, value, Date.now())
    setDraft(clock.current.pending)
    if (!blocked.current) setStatus((current) => (current === 'conflict' ? current : 'idle'))
    if (!blocked.current) schedule()
  }

  function flushNow(): Promise<void> {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    const body = autosaveFlush(clock.current)
    if (!body || blocked.current) return Promise.resolve()
    // The revision is read when its turn comes: a save still on its way brings a new one.
    return persist(body, null)
  }

  function persist(body: string, expected: RevisionStamp | null): Promise<void> {
    const run = saveChain.current.then(() => writeBody(body, expected))
    saveChain.current = run.then(() => undefined, () => undefined)
    return run
  }

  async function writeBody(body: string, stamp: RevisionStamp | null): Promise<void> {
    const relativePath = pathRef.current
    const expected = stamp ?? revisionRef.current
    if (!window.flow || !expected || blocked.current) return
    if (body === clock.current.saved) {
      clock.current = autosaveCommitted(clock.current, body)
      return
    }
    setStatus('saving')
    const result = await window.flow.saveNote({ relativePath, text: body, expected })
    if (pathRef.current !== relativePath) return
    if (result.ok && result.revision && result.text !== null) {
      clock.current = autosaveCommitted(clock.current, result.text)
      revisionRef.current = result.revision
      props.onNote({
        ok: true,
        relativePath,
        bytes: new TextEncoder().encode(result.text).length,
        text: result.text,
        revision: result.revision,
        code: 'ok',
        message: null,
      })
      setConflict(null)
      setBanner(null)
      setDraft(clock.current.pending)
      setStatus(clock.current.pending ? 'saving' : result.code === 'saved' ? 'saved' : 'idle')
      if (clock.current.pending) schedule()
      return
    }
    if (result.conflict) {
      blocked.current = true
      setConflict(result.conflict)
      setStatus('conflict')
      setBanner(null)
      return
    }
    setStatus('idle')
    setBanner(result.message ?? 'The note could not be saved')
  }

  function commitTitle(): Promise<void> {
    if (renaming.current) return renaming.current
    const run = renameTo().finally(() => { renaming.current = null })
    renaming.current = run
    return run
  }

  async function renameTo(): Promise<void> {
    const nextTitle = title.trim()
    if (isRoot || !window.flow || !revisionRef.current || nextTitle.length === 0 || nextTitle === titleFor(props.path)) {
      setTitle(titleFor(props.path))
      return
    }
    // The heading that repeats the name is out of sight, so it follows the name.
    const headingBack = editorRef.current ? renameTitleLine(editorRef.current, nextTitle) : null
    await flushNow()
    if (blocked.current || !revisionRef.current) {
      headingBack?.()
      return
    }
    // A page takes its folder, its place in its parent's order and the links to it along.
    const result = page
      ? await window.flow.renamePage({ relativePath: props.path, nextTitle, expected: revisionRef.current })
      : await window.flow.renameNote({ relativePath: props.path, nextTitle, expected: revisionRef.current })
    if (result.ok && result.code === 'renamed' && result.revision && result.text !== null) {
      pathRef.current = result.relativePath
      revisionRef.current = result.revision
      let text = result.text
      // Typed while the file was getting its name: written under the new one before the screen follows it.
      if (autosaveFlush(clock.current) !== null) {
        await flushNow()
        if (autosaveFlush(clock.current) === null) text = clock.current.saved
      }
      await props.onRenamed({
        ok: true,
        relativePath: result.relativePath,
        bytes: new TextEncoder().encode(text).length,
        text,
        revision: revisionRef.current,
        code: 'ok',
        message: null,
      }, props.path)
      return
    }
    if (result.code === 'unchanged') return
    headingBack?.()
    setTitle(titleFor(props.path))
    setBanner(result.message ?? 'The note could not be renamed')
  }

  async function openHistory(): Promise<void> {
    if (!window.flow) return
    await flushNow()
    setHistoryOpen(true)
    const listed = await window.flow.listVersions(props.path)
    setVersions(listed.versions)
    const first = listed.versions[0]
    if (!first) {
      setSelectedVersion(null)
      setVersionText(null)
      return
    }
    await showVersion(first.id)
  }

  async function showVersion(versionId: string): Promise<void> {
    if (!window.flow) return
    setSelectedVersion(versionId)
    const read = await window.flow.readVersion(props.path, versionId)
    setVersionText(read.ok ? read.text : read.message)
  }

  async function restore(): Promise<void> {
    if (!window.flow || !selectedVersion || !revisionRef.current || dirty || blocked.current) return
    setStatus('saving')
    const result = await window.flow.restoreVersion({
      relativePath: props.path,
      text: note?.text ?? '',
      expected: revisionRef.current,
      versionId: selectedVersion,
    })
    if (result.ok && result.revision && result.text !== null) {
      writingText.current = result.text
      clock.current = autosaveOpen(result.text)
      revisionRef.current = result.revision
      setEpoch((value) => value + 1)
      setStatus('restored')
      props.onNote({
        ok: true,
        relativePath: props.path,
        bytes: new TextEncoder().encode(result.text).length,
        text: result.text,
        revision: result.revision,
        code: 'ok',
        message: null,
      })
      await openHistory()
      return
    }
    if (result.conflict) {
      blocked.current = true
      setConflict(result.conflict)
      setStatus('conflict')
      return
    }
    setStatus('idle')
    setBanner(result.message ?? 'That version could not be restored')
  }

  function focusEnd(event: ReactMouseEvent<HTMLDivElement>): void {
    if (event.target !== event.currentTarget) return
    const view = editorRef.current
    if (!view) return
    const end = view.state.doc.length
    view.focus()
    view.dispatch({ selection: { anchor: end, head: end } })
  }

  // Page inside, from the slash menu: the link goes where the slash was, the text is saved, then the page is made.
  const pageInsideRef = useRef<(view: EditorView, from: number, to: number) => void>(() => undefined)
  pageInsideRef.current = (view, from, to) => {
    const current = pageRef.current
    const parent = current?.trail[current.trail.length - 1]
    if (!current || !parent) return
    const name = freeName('Untitled', parent.children.map((child) => child.title))
    const link = `[[${folderOf(`${parent.folderPath}/${name}.md`)}|${name}]]`
    view.dispatch({ changes: { from, to, insert: link }, selection: { anchor: from + link.length } })
    void flushNow().then(() => current.onAdd(name))
  }
  const addInside = async (): Promise<void> => {
    if (!page) return
    await flushNow()
    await page.onAdd()
  }

  const outline = useMemo(() => noteOutline(draft ?? note?.text ?? ''), [draft, note?.text])
  const goToLine = (line: number): void => {
    setOutlineOpen(false)
    const view = editorRef.current
    if (!view || line >= view.state.doc.lines) return
    const pos = view.state.doc.line(line + 1).from
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) })
    view.focus()
  }
  if (!note) return <div className="view" data-testid="note"><p className="muted">Loading note…</p></div>
  if (page && here && !here.hasNote && (!note.ok || note.text === null)) {
    // A folder that is a page before it has words of its own.
    return (
      <div className="view note-view" data-testid="note">
        <div className="note-sheet">
          <PageCrumbs page={page} />
          <h1 className="note-title-static" data-testid="note-title">{here.title}</h1>
          <button type="button" className="page-blank" data-testid="page-blank" onClick={() => void page.onStart()}>Write something</button>
          <PageKids page={page} onAdd={() => void addInside()} />
        </div>
      </div>
    )
  }
  if (!note.ok || note.text === null || !note.revision) {
    return (
      <div className="view note-view" data-testid="note">
        <div className="note-sheet">
          {page ? <PageCrumbs page={page} /> : <NoteCrumb path={props.path} onOpenFolder={props.onOpenFolder} />}
          <h1 className="note-title-static">{here && isRoot ? here.title : titleFor(props.path)}</h1>
        </div>
        {note.code === 'not_text' ? (
          <>
            {imageEmbedPath(props.path) || ['audio', 'video'].includes(mediaKind(props.path) ?? '') ? <div className="note-sheet"><MediaView raw={props.path} notePath="" /></div> : <section className="panel"><p>Karto does not show this kind of file yet. It stays in the folder unchanged</p></section>}
            <p><button type="button" className="button-secondary" onClick={() => void window.flow?.revealPath(props.path)}>Show in Finder</button></p>
          </>
        ) : <section className="panel"><p>{note.message}</p></section>}
      </div>
    )
  }

  const statusLabel = status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : status === 'conflict' || incoming ? 'Conflict' : status === 'restored' ? 'Restored' : ''

  return (
    <div className="view note-view" data-testid="note">
      {banner ? <p className="notice" role="alert">{banner}</p> : null}
      {incoming ? (
        <SideBySide
          testId="note-external"
          message="This note was edited in another app while you were editing. Karto has not overwritten either version"
          leftLabel="On disk"
          rightLabel="Your edits"
          left={incoming.text ?? ''}
          right={draft ?? incoming.text ?? ''}
          leftTestId="external-disk"
          rightTestId="external-draft"
        >
          <div className="button-row">
            <button
              type="button"
              className="button-secondary"
              data-testid="keep-disk"
              onClick={() => {
                const disk = incoming.text ?? ''
                writingText.current = disk
                clock.current = autosaveOpen(disk)
                blocked.current = false
                setDraft(null)
                setConflict(null)
                setStatus('idle')
                setEpoch((value) => value + 1)
                props.onNote(incoming)
                props.onIncomingClear()
                if (window.flow) void window.flow.dismissNoteConflicts(props.path)
              }}
            >
              Keep the file on disk
            </button>
            <button
              type="button"
              className="button-primary"
              data-testid="keep-edit"
              disabled={!incoming.revision}
              onClick={() => {
                if (!incoming.revision) return
                blocked.current = false
                props.onIncomingClear()
                void persist(clock.current.pending ?? writingText.current, incoming.revision)
              }}
            >
              Save your edits
            </button>
          </div>
        </SideBySide>
      ) : null}
      {conflict ? (
        <SideBySide
          testId="note-conflict"
          message={conflict.message}
          leftLabel="On disk"
          rightLabel="Your edits"
          left={conflict.disk}
          right={conflict.attemptedBody}
          leftTestId="conflict-disk"
          rightTestId="conflict-draft"
        >
          <div className="button-row">
            <button
              type="button"
              className="button-secondary"
              data-testid="keep-disk"
              onClick={() => {
                setConflict(null)
                blocked.current = false
                setDraft(null)
                setStatus('idle')
                if (window.flow) void window.flow.dismissNoteConflicts(props.path)
                void window.flow?.readNote(props.path).then((next) => {
                  if (next.ok && next.text !== null) {
                    writingText.current = next.text
                    clock.current = autosaveOpen(next.text)
                    setEpoch((value) => value + 1)
                  }
                  props.onNote(next)
                })
              }}
            >
              Keep the file on disk
            </button>
            <button type="button" className="button-primary" data-testid="keep-edit" onClick={() => void window.flow?.readNote(props.path).then((next) => {
              if (!next.revision) return
              blocked.current = false
              setConflict(null)
              void persist(conflict.attemptedBody, next.revision)
            })}>
              Save your edits
            </button>
          </div>
        </SideBySide>
      ) : null}
      <div className="note-sheet" data-page={page ? 'true' : undefined}>
        {page ? <PageCrumbs page={page} /> : <NoteCrumb path={props.path} onOpenFolder={props.onOpenFolder} />}
        <div className="note-title-row">
          <input
            ref={titleRef}
            className="note-title"
            data-testid="note-title"
            aria-label={page ? 'Page title' : 'Note title'}
            readOnly={isRoot}
            title={isRoot ? 'The project’s own page takes the project’s name' : undefined}
            value={isRoot && here ? here.title : title}
            onChange={(event) => setTitle(event.target.value)}
            onBlur={() => void commitTitle()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                event.currentTarget.blur()
                // On a page, Enter goes on to the text, as in Notion.
                if (page) window.requestAnimationFrame(() => editorRef.current?.focus())
              }
            }}
          />
          <span className="note-status" data-testid="note-status" data-state={incoming ? 'conflict' : status} aria-live="polite">{statusLabel}</span>
          {outline.length >= 2 ? (
            <div className="menu" ref={outlineRef}>
              <button type="button" className="note-more" data-testid="note-outline" aria-label="Contents" title="Contents" aria-expanded={outlineOpen} onClick={() => setOutlineOpen((open) => !open)}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M2.5 4h11M5 8h8.5M7.5 12h6" /></svg>
              </button>
              {outlineOpen ? (
                <div role="menu" className="menu-popover note-outline-menu" data-testid="note-outline-menu">
                  {outline.map((item) => (
                    <button key={item.line} type="button" role="menuitem" className="menu-item note-outline-item" data-level={item.level} style={{ paddingLeft: 12 + (item.level - 1) * 14 }} onClick={() => goToLine(item.line)}>
                      {item.title}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <ShareButton path={props.path} onBefore={flushNow} />
          <div className="menu" ref={menuRef}>
            <button
              type="button"
              className="note-more"
              data-testid="note-more"
              aria-label="Note actions"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              …
            </button>
            {menuOpen ? (
              <div role="menu" className="menu-popover note-more-menu">
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="mode-source"
                  onClick={() => {
                    setSource((value) => !value)
                    setMenuOpen(false)
                  }}
                >
                  {source ? 'Editing' : 'Source'}
                </button>
                {props.onGraph ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-item"
                    data-testid="note-graph"
                    onClick={() => {
                      setMenuOpen(false)
                      props.onGraph?.(props.path)
                    }}
                  >
                    Show in Universe
                  </button>
                ) : null}
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  data-testid="note-history"
                  onClick={() => {
                    setMenuOpen(false)
                    void openHistory()
                  }}
                >
                  History
                </button>
              </div>
            ) : null}
          </div>
        </div>
        {source ? <p className="note-source-hint">Source shows the file as it will be saved, including properties and Markdown marks</p> : null}
        <div className="note-column" onMouseDown={focusEnd}>
          <WritingEditor
            key={`${props.path}:${source ? 'source' : 'live'}:${epoch}:${page ? 'page' : 'note'}`}
            onPageInside={page ? (view, from, to) => pageInsideRef.current(view, from, to) : undefined}
            text={note.text}
            notePath={props.path}
            title={isRoot && here ? here.title : titleFor(props.path)}
            source={source}
            heading={props.heading ?? null}
            onOpenLink={props.onOpenLink}
            onTag={props.onTag}
            onChange={onEdit}
            onBlur={() => void flushNow()}
            onView={(view) => { editorRef.current = view }}
          />
        </div>
        {page ? <PageKids page={page} onAdd={() => void addInside()} /> : null}
      </div>
      <LinkedMentions path={props.path} revision={note.revision.sha256} onOpen={(target) => props.onOpenLink?.(target)} />
      {historyOpen ? (
        <section className="panel" data-testid="note-history-panel">
          <h2>Previous versions</h2>
          {versions.length === 0 ? <p>No previous versions yet. Karto keeps one on every change, yours or an agent’s</p> : null}
          {versions.length > 0 ? (
            <div className="history-layout">
              <ul className="history-list">
                {versions.map((version) => (
                  <li key={version.id}>
                    <button
                      type="button"
                      className="recent-button"
                      data-testid="history-version"
                      aria-pressed={selectedVersion === version.id}
                      onClick={() => void showVersion(version.id)}
                    >
                      <span>{formatVersion(version.savedAtMs)}{version.who ? <span className="history-who"> · {version.who}</span> : null}</span>
                      <span className="recent-date">{version.id.startsWith('snap:') ? 'snapshot' : `${version.bytes} bytes`}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {versionText !== null && selectedVersion ? (
                <div>
                  <SideBySide
                    testId="note-restore"
                    message="The previous version is on the left. The file on disk is on the right"
                    leftLabel="Previous version"
                    rightLabel="Current file"
                    left={versionText}
                    right={note.text ?? ''}
                    leftTestId="history-previous"
                    rightTestId="history-current"
                  >
                    <button type="button" className="button-primary" data-testid="restore-version" disabled={dirty || status === 'saving' || blocked.current} onClick={() => void restore()}>
                      Restore this version
                    </button>
                  </SideBySide>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}

/** Notes that link here, from the index; refreshed when this note's revision changes. */
function LinkedMentions(props: { path: string; revision: string; onOpen: (target: string) => void }) {
  const [links, setLinks] = useState<Array<{ path: string; title: string; context: string }> | null>(null)
  useEffect(() => {
    let cancelled = false
    if (!window.flow?.backlinks) return
    void window.flow.backlinks(props.path).then((result) => {
      if (!cancelled) setLinks(result.ok ? result.links : [])
    }).catch(() => {
      if (!cancelled) setLinks([])
    })
    return () => {
      cancelled = true
    }
  }, [props.path, props.revision])
  if (!links || links.length === 0) return null
  const byNote = new Map<string, { title: string; contexts: string[] }>()
  for (const link of links) {
    const entry = byNote.get(link.path) ?? { title: link.title, contexts: [] }
    if (entry.contexts.length < 3) entry.contexts.push(link.context)
    byNote.set(link.path, entry)
  }
  return (
    <section className="panel backlinks" data-testid="backlinks">
      <h2>Linked mentions <span className="muted">{byNote.size}</span></h2>
      <ul className="backlink-list">
        {[...byNote.entries()].map(([path, entry]) => (
          <li key={path} className="backlink" data-testid="backlink" data-path={path}>
            <button type="button" className="backlink-title" onClick={() => props.onOpen(path.replace(/\.md$/i, ''))}>{entry.title}</button>
            {entry.contexts.map((context, index) => <p key={index} className="backlink-context">{context}</p>)}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Project / Parent / Page, each one a way back up. */
function PageCrumbs(props: { page: PageView }) {
  const last = props.page.trail.length - 1
  return (
    <nav className="page-crumbs" aria-label="Path" data-testid="page-crumbs">
      {props.page.trail.map((node, index) => (
        <span key={node.notePath} className="page-crumb">
          {index > 0 ? <span className="sep" aria-hidden="true">/</span> : null}
          <button type="button" data-testid="page-crumb" aria-current={index === last ? 'page' : undefined} onClick={() => props.page.onOpen(node)}>{node.title}</button>
        </span>
      ))}
    </nav>
  )
}

/** The pages inside this one, and a plain Add page under them. */
function PageKids(props: { page: PageView; onAdd: () => void }) {
  const here = props.page.trail[props.page.trail.length - 1]
  const [adding, setAdding] = useState(false)
  if (!here) return null
  return (
    <section className="page-kids" data-testid="page-kids">
      {here.children.length > 0 ? <h2>Pages inside</h2> : null}
      {here.children.map((child) => {
        const count = pageCount(child)
        return (
          <button key={child.notePath} type="button" className="page-kid" data-testid="page-kid" onClick={() => props.page.onOpen(child)}>
            <NoteIcon />
            <span>{child.title}</span>
            {count > 0 ? <small>{count === 1 ? '1 page' : `${count} pages`}</small> : null}
          </button>
        )
      })}
      <button
        type="button"
        className="page-new"
        data-testid="page-new"
        disabled={adding}
        onClick={() => {
          setAdding(true)
          Promise.resolve(props.onAdd()).finally(() => setAdding(false))
        }}
      >
        Add page
      </button>
    </section>
  )
}

/** Folder / Folder / Note: each folder is a way back up. */
function NoteCrumb(props: { path: string; onOpenFolder?: (relativePath: string) => void }) {
  const parts = props.path.split('/').filter((part) => part.length > 0)
  const last = parts.length - 1
  return (
    <nav className="page-crumbs" aria-label="Path" data-testid="note-crumbs" title={props.path}>
      {parts.map((part, index) => {
        const folder = parts.slice(0, index + 1).join('/')
        const label = index === last ? part.replace(/\.md$/i, '') : part
        return (
          <span key={folder} className="page-crumb">
            {index > 0 ? <span className="sep" aria-hidden="true">/</span> : null}
            {index === last || !props.onOpenFolder
              ? <button type="button" aria-current={index === last ? 'page' : undefined} disabled={index !== last}>{label}</button>
              : <button type="button" data-testid="note-crumb" onClick={() => props.onOpenFolder?.(folder)}>{label}</button>}
          </span>
        )
      })}
    </nav>
  )
}

function WritingEditor(props: {
  text: string
  notePath: string
  /** The name shown above the text. */
  title: string
  source: boolean
  heading: string | null
  onOpenLink?: (target: string) => void
  onTag?: (tag: string) => void
  onChange: (text: string) => void
  onBlur: () => void
  onView: (view: EditorView | null) => void
  /** Set on a page: Page inside in the slash menu. */
  onPageInside?: (view: EditorView, from: number, to: number) => void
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
    writingText.current = props.text
    const view = new EditorView({
      parent,
      state: createNoteEditorState(props.text, [
        history(),
        keymap.of([...historyKeymap, ...markdownKeymap, ...defaultKeymap]),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'data-testid': 'note-text' }),
        // A crashed extension is otherwise reported through window.onerror only; say so in the console.
        EditorView.exceptionSink.of((error) => console.error('Editor extension failed:', error)),
        syntaxHighlighting(noteHighlight),
        ...(props.source ? [] : [hideTitleLine(props.text, props.title), livePreview(props.notePath), slashMenu(), formatToolbar()]),
        ...(props.onOpenLink ? [noteLinkFacet.of(props.onOpenLink)] : []),
        ...(props.onTag ? [tagSearchFacet.of(props.onTag)] : []),
        ...(props.onPageInside ? [pageInsideFacet.of(props.onPageInside)] : []),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          const next = update.state.sliceDoc()
          writingText.current = next
          onChange.current(next)
        }),
        EditorView.domEventHandlers({
          blur: () => {
            onBlur.current()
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
    const start = firstShown(view.state)
    if (start > 0) view.dispatch({ selection: { anchor: start } })
    onView.current(view)
    if (props.heading) {
      const line = headingLine(props.text, props.heading)
      if (line !== null && line < view.state.doc.lines) {
        const pos = view.state.doc.line(line + 1).from
        window.requestAnimationFrame(() => view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 24 }) }))
      }
    }
    return () => {
      onView.current(null)
      view.destroy()
    }
  }, [])
  return <div ref={host} className={props.source ? 'note-source-editor' : 'note-editor'} data-testid="note-editor" />
}

function titleFor(path: string): string {
  const name = path.split('/').pop() ?? path
  return entryLabel(name, 'note')
}

function formatVersion(savedAtMs: number): string {
  return new Date(savedAtMs).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
