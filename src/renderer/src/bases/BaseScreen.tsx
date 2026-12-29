import { useEffect, useMemo, useRef, useState } from 'react'
import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import { draggable, dropTargetForElements, monitorForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import {
  addDays, BASE_LAYOUTS, baseProblems, toneOf, boardColumns, calendarWeeks, coverOf, dayOf, displayName, displayValue, groupRows, inBase, noteMatches, NO_VALUE, pieceOf, rowsByDay, summaryOf, valueOf, viewRows,
  type BaseDefinition, type BaseLayout, type BaseNote, type BaseView,
} from '../../../domain/bases'
import { propertyChoices, propertyKind, type PropertyKind } from '../../../domain/properties-view'
import { baseFolderOf } from '../../../domain/content-plan'
import type { BaseResult } from '../../../shared/ipc'
import { vaultImageSrc } from '../../../shared/images'
import { useReadOnly } from '../shell/read-only'
import { ShareButton } from '../share/ShareButton'

/**
 * An Obsidian `.base` file: its views over the vault's notes, read through the index. A view is a table, a
 * board, a calendar or cards, as in Notion: each note is a page, and the layout is only how the pages are laid
 * out. In the table a cell is edited where it is; on the board a card dropped in a column takes that column's
 * value; in the calendar a card dropped on a day takes that date. The name opens the note.
 *
 * The same screen stands inside a note, for `![[Name.base]]` and for a base written in a code block: without the
 * page's header and without the tools that change the view.
 */

type Value = string | number | boolean | string[] | null

const LAYOUT_LABEL: Record<BaseLayout, string> = { table: 'Table', board: 'Board', calendar: 'Calendar', cards: 'Cards', list: 'List' }
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function todayKey(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function BaseScreen(props: {
  relativePath: string
  tick: number
  onOpenNote: (relativePath: string) => void
  /** A folder in the path above the base was clicked. */
  onOpenFolder?: (relativePath: string) => void
  /** The view to show first, by its type or name, as Board, Calendar or Table in a folder ask for. */
  initialView?: string | null
  /** Shown inside this note: what `this` means in the base. `source` is the base itself when it is a code block. */
  inside?: { notePath: string; source?: string }
  /** A link in a cell was clicked. */
  onOpenLink?: (target: string, fromPath: string) => void
}) {
  const source = props.inside?.source
  const readOnly = useReadOnly()
  // Month or week, where the choice is the reader's own and is not written to the base.
  const [readMode, setReadMode] = useState<'month' | 'week' | null>(null)
  const inside = props.inside?.notePath
  const [result, setResult] = useState<BaseResult | null>(null)
  const [viewIndex, setViewIndex] = useState(0)
  const [editing, setEditing] = useState<{ path: string; column: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let cancelled = false
    void window.flow?.readBase(props.relativePath, source).then((next) => {
      if (!cancelled) setResult(next)
    })
    return () => {
      cancelled = true
    }
  }, [props.relativePath, source, props.tick, reload])
  useEffect(() => {
    setViewIndex(0)
    setEditing(null)
    setResult(null)
  }, [props.relativePath])
  // Board, Calendar or Table asked for from a folder: the first view of that kind once the base is read.
  const wanted = useRef<string | null>(null)
  useEffect(() => {
    wanted.current = props.initialView ?? null
  }, [props.relativePath, props.initialView])
  useEffect(() => {
    if (!wanted.current || !result?.ok || !result.base) return
    const want = wanted.current.toLowerCase()
    wanted.current = null
    const found = result.base.views.findIndex((item) => item.type === want || item.name.toLowerCase() === want)
    if (found >= 0) setViewIndex(found)
  }, [result])
  const name = (props.relativePath.split('/').pop() ?? props.relativePath).replace(/\.base$/i, '')
  const base = result?.ok ? result.base : null
  const view: BaseView | null = base ? base.views[Math.min(viewIndex, base.views.length - 1)] ?? base.views[0] ?? null : null
  const seen = useMemo(() => (result && base ? inBase(result.notes, base, result.notes.find((note) => note.path === (inside ?? props.relativePath)) ?? null) : []), [result, base, inside, props.relativePath])
  const rows = useMemo(() => (base && view ? viewRows(seen, base, view) : []), [seen, base, view])
  // The notes the base itself sees: what its properties and their values are read from.
  const members = useMemo(() => (base ? seen.filter((note) => noteMatches(note, base.filters)) : []), [seen, base])
  const columns = view && view.order.length > 0 ? view.order : ['file.name']
  const kinds = useMemo(() => kindsOf(members), [members])

  const write = async (path: string, column: string, value: Value): Promise<void> => {
    if (!window.flow) return
    setNotice(null)
    const written = await window.flow.setNoteProperty({ relativePath: path, key: column, value })
    if (!written.ok) {
      setNotice(written.message ?? 'The note could not be changed')
      return
    }
    setReload((n) => n + 1)
  }

  const commit = async (row: BaseNote, column: string, raw: string | string[]): Promise<void> => {
    setEditing(null)
    const kind = kinds.get(column)?.kind
    if (Array.isArray(raw)) {
      if (displayValue(raw) === displayValue(valueOf(row, column))) return
      await write(row.path, column, raw.length === 0 ? null : raw)
      return
    }
    const value = raw.trim()
    if (value === displayValue(valueOf(row, column))) return
    await write(row.path, column, value.length === 0 ? null : kind === 'number' && Number.isFinite(Number(value)) ? Number(value) : value)
  }

  const changeView = async (patch: Parameters<NonNullable<typeof window.flow>['setBaseView']>[0]['patch']): Promise<void> => {
    if (!window.flow) return
    setNotice(null)
    const written = await window.flow.setBaseView({ relativePath: props.relativePath, index: Math.min(viewIndex, (base?.views.length ?? 1) - 1), patch })
    if (!written.ok) {
      setNotice(written.message ?? 'The view could not be changed')
      return
    }
    setReload((n) => n + 1)
  }

  const folder = base && !readOnly ? baseFolderOf(base.filters) : null
  /** A new page in the base's folder with the values of where it was asked for, opened to be named and written. */
  const newPage = async (values: Record<string, Value>): Promise<void> => {
    if (!window.flow || folder === null) return
    setNotice(null)
    let made: Awaited<ReturnType<NonNullable<typeof window.flow>['createNote']>> | null = null
    for (let attempt = 1; attempt <= 30; attempt += 1) {
      made = await window.flow.createNote({ template: null, folder, name: attempt === 1 ? 'Untitled' : `Untitled ${attempt}` })
      if (made.status === 'created' && made.relativePath) break
      // A name already taken comes back as an error that names the path: try the next one.
      if (made.status !== 'error' || made.relativePath === null) break
    }
    if (!made || made.status !== 'created' || !made.relativePath) {
      setNotice(made?.message ?? 'The page could not be made')
      return
    }
    for (const [key, value] of Object.entries(values)) {
      if (value !== null) await window.flow.setNoteProperty({ relativePath: made.relativePath, key, value })
    }
    props.onOpenNote(made.relativePath)
  }

  if (!result) return <div className="view" data-testid="base"><p className="muted">Reading the base…</p></div>
  if (!result.ok || !base || !view) {
    return (
      <div className="view" data-testid="base">
        <header className="view-header"><div className="view-title"><h1>{name}</h1></div></header>
        <section className="panel"><p>{result.message ?? 'The base could not be read'}</p></section>
      </div>
    )
  }
  const groupProperty = boardProperty(view, kinds)
  const dateProperty = calendarProperty(view, kinds)
  const cardColumns = columns.filter((column) => column !== 'file.name' && column !== (view.type === 'board' ? groupProperty : view.type === 'calendar' ? dateProperty : ''))
  const openLink = (target: string, from: string): void => props.onOpenLink?.(target, from)
  const card = (row: BaseNote) => <BaseCard key={row.path} row={row} base={base} view={view} columns={cardColumns} onOpen={() => props.onOpenNote(row.path)} />
  const groups = view.type === 'board' || view.type === 'calendar' ? [] : groupRows(rows, view)
  const summed = columns.some((column) => view.summaries[column])
  const summaryRow = (of: readonly BaseNote[], key: string) => (
    <tr key={key} className="base-summary" data-testid="base-summary">
      {columns.map((column) => {
        const name = view.summaries[column]
        return <td key={column}>{name ? <><span className="muted">{name}</span> {summaryOf(of, base, column, name)}</> : null}</td>
      })}
    </tr>
  )
  // After the rows and the cells, so that everything the base asked for in vain is known.
  for (const row of rows.slice(0, 1)) for (const column of columns) valueOf(row, column)
  const problems = baseProblems(seen)
  return (
    <div className={`${props.inside ? 'base-inside' : 'view'} base-view base-view-${view.type}`} data-testid="base">
      {props.inside ? null : <header className="view-header">
        <div className="view-title">
          <h1>{name}</h1>
          <p className="subtitle base-path">
            {props.relativePath.split('/').slice(0, -1).map((part, index, parts) => (
              <span key={index}>
                {props.onOpenFolder
                  ? <button type="button" className="crumb-link" data-testid="base-crumb" onClick={() => props.onOpenFolder?.(parts.slice(0, index + 1).join('/'))}>{part}</button>
                  : part}
                <span className="sep" aria-hidden="true"> / </span>
              </span>
            ))}
            <span>{rows.length === 1 ? '1 page' : `${rows.length} pages`}</span>
          </p>
        </div>
        {readOnly ? null : <ShareButton path={props.relativePath} />}
      </header>}
      {notice ? <p className="banner" role="alert" data-testid="base-notice">{notice}</p> : null}
      {problems.length > 0 ? (
        <details className="base-problems" data-testid="base-problems">
          <summary>{problems.length === 1 ? '1 formula or filter in this base does not work in Karto' : `${problems.length} formulas or filters in this base do not work in Karto`}</summary>
          <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </details>
      ) : null}
      {view.foreign ? <p className="muted base-foreign" data-testid="base-foreign">Karto has no {view.foreign} layout, so this view shows as a table</p> : null}
      <div className="base-bar">
        {base.views.length > 1 ? (
          <div className="base-tabs" role="tablist">
            {base.views.map((item, index) => (
              <button key={`${item.name}:${index}`} type="button" role="tab" className="base-tab" data-testid="base-view" aria-selected={index === viewIndex} onClick={() => setViewIndex(index)}>
                {item.name}
              </button>
            ))}
          </div>
        ) : <span />}
        {source === undefined && !props.inside && !readOnly ? <div className="base-tools">
          {view.type === 'board' ? (
            <PropertyPicker label="Group by" value={groupProperty} options={[...kinds.entries()].filter(([, meta]) => meta.kind === 'choice' || meta.kind === 'list' || meta.kind === 'text').map(([key]) => key)} base={base} onChange={(value) => void changeView({ groupBy: value })} />
          ) : null}
          {view.type === 'calendar' ? (
            <PropertyPicker label="Date" value={dateProperty} options={[...kinds.entries()].filter(([, meta]) => meta.kind === 'date').map(([key]) => key)} base={base} onChange={(value) => void changeView({ dateProperty: value })} />
          ) : null}
          <div className="base-layouts" role="radiogroup" aria-label="Layout">
            {BASE_LAYOUTS.map((layout) => (
              <button key={layout} type="button" role="radio" className="base-layout" data-testid={`base-layout-${layout}`} aria-checked={view.type === layout && !view.foreign} onClick={() => {
                if (view.type === layout && !view.foreign) return
                const patch: { type: BaseLayout; groupBy?: string; dateProperty?: string } = { type: layout }
                if (layout === 'board' && !view.groupBy && groupProperty) patch.groupBy = groupProperty
                if (layout === 'calendar' && !view.dateProperty && dateProperty) patch.dateProperty = dateProperty
                void changeView(patch)
              }}>
                {LAYOUT_LABEL[layout]}
              </button>
            ))}
          </div>
        </div> : null}
      </div>
      {view.type === 'board' ? (
        groupProperty ? (
          <BoardLayout onNew={folder === null || /^(?:file|formula)\./.test(groupProperty) ? null : (value) => void newPage({ [groupProperty]: value === NO_VALUE ? null : value })} rows={rows} view={view} property={groupProperty} known={kinds.get(groupProperty)?.choices ?? []} card={card} onMove={(path, value) => {
            const row = rows.find((item) => item.path === path)
            const current = row ? valueOf(row, groupProperty) : null
            const next: Value = value === NO_VALUE ? null : Array.isArray(current) ? [value, ...current.slice(1).map((item) => displayValue(item)).filter((item) => item !== value)] : value
            void write(path, groupProperty, next)
          }} />
        ) : <p className="muted base-empty">Add a property such as status to the pages, then pick it in Group by</p>
      ) : view.type === 'calendar' ? (
        dateProperty ? (
          <CalendarLayout onNew={folder === null ? null : (day) => void newPage({ [dateProperty]: day })} rows={rows} view={readMode ? { ...view, calendarMode: readMode } : view} property={dateProperty} card={card} onMode={(mode) => (readOnly ? setReadMode(mode) : void changeView({ calendarMode: mode }))} onMove={(path, day) => void write(path, dateProperty, day)} />
        ) : <p className="muted base-empty">Add a date property such as date to the pages, then pick it in Date</p>
      ) : view.type === 'list' ? (
        <div className="base-groups">
          {groups.map((group) => (
            <section key={group.label} className="base-group" data-testid="base-group">
              {view.groupBy ? <h2 className="group-title">{labelOf(group.label)}<span className="muted"> {group.rows.length}</span></h2> : null}
              <ul className={`base-list base-list-${view.markers}`} data-testid="base-list">
                {group.rows.map((row) => <ListRow key={row.path} row={row} view={view} columns={columns} onOpen={() => props.onOpenNote(row.path)} onOpenLink={openLink} />)}
              </ul>
            </section>
          ))}
          {rows.length === 0 ? <p className="muted">No notes match this view</p> : null}
        </div>
      ) : view.type === 'cards' ? (
        <div className="base-groups">
          {groups.map((group) => (
            <section key={group.label} className="base-group" data-testid="base-group">
              {view.groupBy ? <h2 className="group-title">{labelOf(group.label)}<span className="muted"> {group.rows.length}</span></h2> : null}
              <div className="base-cards">{group.rows.map(card)}</div>
            </section>
          ))}
        </div>
      ) : (
        <div className="note-table-wrap base-table-wrap">
          <table className="base-table" data-testid="base-table">
            <thead>
              <tr>{columns.map((column) => <th key={column}>{displayName(base, column)}</th>)}</tr>
            </thead>
            <tbody>
              {groups.flatMap((group) => [
                view.groupBy ? <tr key={`group:${group.label}`} className="base-group-row" data-testid="base-group"><td colSpan={columns.length}>{labelOf(group.label)}<span className="muted"> {group.rows.length}</span></td></tr> : null,
                view.groupBy && summed ? summaryRow(group.rows, `summary:${group.label}`) : null,
                ...group.rows.map((row) => (
                <tr key={row.path} className="base-row" data-testid="base-row" data-path={row.path}>
                  {columns.map((column) => {
                    if (column === 'file.name') {
                      return <td key={column}><button type="button" className="base-link base-open" data-testid="base-open" onClick={() => props.onOpenNote(row.path)}>{row.name}</button></td>
                    }
                    const raw = valueOf(row, column)
                    // Only a note's own property is changed here: a formula and a file's facts are worked out.
                    if (readOnly || /^(?:file|formula)\./.test(column) || row.ext.toLowerCase() !== 'md') return <td key={column}><Pieces value={raw} from={row.path} onOpenLink={openLink} chips={readOnly && kinds.get(column)?.kind === 'list'} /></td>
                    if (typeof raw === 'boolean') return <td key={column}><input type="checkbox" className="base-check" data-testid="base-check" aria-label={displayName(base, column)} checked={raw} onChange={() => void write(row.path, column, !raw)} /></td>
                    const current = displayValue(raw)
                    const meta = kinds.get(column) ?? { kind: 'text' as const, choices: [] }
                    if (editing && editing.path === row.path && editing.column === column) {
                      return (
                        <td key={column} className="base-cell-editing">
                          {meta.kind === 'list'
                            ? <ListEditor choices={meta.choices} initial={listOf(raw)} onCommit={(value) => void commit(row, column, value)} onCancel={() => setEditing(null)} />
                            : <CellEditor kind={meta.kind} choices={meta.choices} initial={current} onCommit={(value) => void commit(row, column, value)} onCancel={() => setEditing(null)} />}
                        </td>
                      )
                    }
                    return (
                      <td key={column}>
                        <button type="button" className={`base-cell ${current ? '' : 'base-cell-empty'}`} data-testid="base-cell" data-column={column} title="Click to change" onClick={() => setEditing({ path: row.path, column })}>
                          {current ? <Pieces value={raw} from={row.path} onOpenLink={openLink} chips={meta.kind === 'list'} /> : '—'}
                        </button>
                      </td>
                    )
                  })}
                </tr>
                )),
              ])}
            </tbody>
            {summed && !view.groupBy ? <tfoot>{summaryRow(rows, 'summary')}</tfoot> : null}
          </table>
          {rows.length === 0 ? <p className="muted">No notes match this view</p> : null}
          {folder !== null ? <button type="button" className="base-new" data-testid="base-new" onClick={() => void newPage({})}>New page</button> : null}
        </div>
      )}
    </div>
  )
}

/** Every property the notes have, with the editor it wants and the values it already takes. */
function kindsOf(notes: readonly BaseNote[]): Map<string, { kind: PropertyKind; choices: string[] }> {
  const keys = new Set<string>()
  for (const note of notes) for (const key of Object.keys(note.properties)) if (key !== 'pages' && key !== 'karto' && key !== 'flow') keys.add(key)
  const map = new Map<string, { kind: PropertyKind; choices: string[] }>()
  for (const key of [...keys].sort()) {
    const values = notes.map((note) => valueOf(note, key))
    map.set(key, { kind: propertyKind(values), choices: propertyChoices(values, 24) })
  }
  return map
}

/** What a board groups by: the view's own groupBy, else status, else the first property with a few values. */
function boardProperty(view: BaseView, kinds: Map<string, { kind: PropertyKind }>): string | null {
  if (view.groupBy) return view.groupBy.property
  if (kinds.has('status')) return 'status'
  return [...kinds.entries()].find(([, meta]) => meta.kind === 'choice')?.[0] ?? null
}

/** What a calendar places cards by: the view's own, else date, else the first property that holds dates. */
function calendarProperty(view: BaseView, kinds: Map<string, { kind: PropertyKind }>): string | null {
  if (view.dateProperty) return view.dateProperty
  if (kinds.get('date')?.kind === 'date') return 'date'
  return [...kinds.entries()].find(([, meta]) => meta.kind === 'date')?.[0] ?? null
}

function listOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => displayValue(item)).filter((item) => item.length > 0)
  const text = displayValue(value)
  return text ? [text] : []
}

/** A group's or a column's name: a link as its title, the empty group in words. */
function labelOf(value: string): string {
  if (value === NO_VALUE) return 'No value'
  const piece = pieceOf(value)
  return piece.kind === 'link' && !piece.external ? piece.text : value
}

/** A value as it reads: links that open, pictures, lists as chips, text. */
function Pieces(props: { value: unknown; from: string; onOpenLink: (target: string, from: string) => void; chips?: boolean }) {
  if (Array.isArray(props.value) || props.chips) {
    const items = Array.isArray(props.value) ? props.value : [props.value]
    return (
      <span className="base-chips">
        {items.filter((item) => displayValue(item).length > 0).map((item, index) => {
          const piece = pieceOf(item)
          return piece.kind === 'text'
            ? <span key={index} className="base-chip" data-tone={toneOf(piece.text)}>{piece.text}</span>
            : <Pieces key={index} value={item} from={props.from} onOpenLink={props.onOpenLink} />
        })}
      </span>
    )
  }
  if (typeof props.value === 'boolean') return <input type="checkbox" className="base-check" checked={props.value} readOnly tabIndex={-1} />
  const piece = pieceOf(props.value)
  if (piece.kind === 'image') return <img className="base-picture" src={pictureSrc(piece, props.from)} alt="" />
  if (piece.kind === 'link') {
    // A span, not a button: the cell around it is one already.
    return (
      <span className="base-link" role="link" title={piece.target} onClick={(event) => {
        event.stopPropagation()
        if (piece.external) void window.flow?.openTrailTarget({ url: piece.target })
        else props.onOpenLink(piece.target, props.from)
      }}>{piece.text}</span>
    )
  }
  return <>{piece.kind === 'text' ? piece.text : ''}</>
}

function pictureSrc(piece: { target: string; external: boolean }, from: string): string {
  return piece.external ? piece.target : vaultImageSrc(piece.target.split('#')[0]!, from)
}

/** A row of a list: the first property opens the note, the others follow on the line or go under it. */
function ListRow(props: { row: BaseNote; view: BaseView; columns: string[]; onOpen: () => void; onOpenLink: (target: string, from: string) => void }) {
  const [first, ...rest] = props.columns
  const shown = rest.filter((column) => displayValue(valueOf(props.row, column)).length > 0)
  const value = (column: string) => <Pieces value={valueOf(props.row, column)} from={props.row.path} onOpenLink={props.onOpenLink} />
  const title = displayValue(valueOf(props.row, first ?? 'file.name')) || props.row.name
  return (
    <li data-testid="base-row" data-path={props.row.path}>
      <button type="button" className="base-link base-open" data-testid="base-open" onClick={props.onOpen}>{labelOf(title)}</button>
      {props.view.indent
        ? shown.length > 0 ? <ul className="base-list">{shown.map((column) => <li key={column}>{value(column)}</li>)}</ul> : null
        : shown.map((column) => <span key={column}><span className="muted">{props.view.separator.trimEnd()} </span>{value(column)}</span>)}
    </li>
  )
}

function Cover(props: { row: BaseNote; view: BaseView }) {
  const [broken, setBroken] = useState(false)
  const piece = props.view.image ? coverOf(props.row, props.view.image) : null
  if (!piece || broken) return null
  // Obsidian's ratio is height by width; without one a cover is a calm landscape.
  const style = { aspectRatio: String(props.view.imageRatio ? 1 / props.view.imageRatio : 16 / 9) }
  if (piece.kind === 'color') return <span className="base-cover" style={{ ...style, background: piece.color }} />
  if (piece.kind !== 'image') return null
  return <img className="base-cover" data-testid="base-cover" style={{ ...style, objectFit: props.view.imageFit }} src={pictureSrc(piece, props.row.path)} alt="" draggable={false} onError={() => setBroken(true)} />
}

function Chips(props: { value: unknown }) {
  return (
    <span className="base-chips">
      {listOf(props.value).map((item) => <span key={item} className="base-chip" data-tone={toneOf(item)}>{labelOf(item)}</span>)}
    </span>
  )
}

function PropertyPicker(props: { label: string; value: string | null; options: string[]; base: BaseDefinition; onChange: (value: string) => void }) {
  const options = props.value && !props.options.includes(props.value) ? [props.value, ...props.options] : props.options
  return (
    <label className="base-picker">
      <span className="muted">{props.label}</span>
      <select value={props.value ?? ''} onChange={(event) => props.onChange(event.target.value)} data-testid="base-picker">
        {props.value ? null : <option value="">—</option>}
        {options.map((option) => <option key={option} value={option}>{displayName(props.base, option)}</option>)}
      </select>
    </label>
  )
}

/** A page as a card: its name, then the view's properties that have a value. It can be dragged. */
function BaseCard(props: { row: BaseNote; base: BaseDefinition; view: BaseView; columns: string[]; onOpen: () => void }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const readOnly = useReadOnly()
  useEffect(() => {
    if (!element || readOnly) return
    return draggable({
      element,
      getInitialData: () => ({ type: 'base-card', path: props.row.path }),
      onDragStart: () => setDragging(true),
      onDrop: () => setDragging(false),
    })
  }, [element, props.row.path, readOnly])
  return (
    <button ref={setElement} type="button" className="base-card" data-testid="base-row" data-path={props.row.path} data-dragging={dragging ? 'true' : 'false'} onClick={props.onOpen}>
      <Cover row={props.row} view={props.view} />
      <span className="base-card-title">{props.row.name}</span>
      {props.columns.map((column) => {
        const raw = valueOf(props.row, column)
        if (Array.isArray(raw)) return raw.length > 0 ? <Chips key={column} value={raw} /> : null
        const value = typeof raw === 'boolean' ? (raw ? 'Yes' : 'No') : labelOf(displayValue(raw))
        return displayValue(raw) ? <span key={column} className="base-card-line"><span className="muted">{displayName(props.base, column)}</span> {value}</span> : null
      })}
    </button>
  )
}

/** Hears a card dropped on a target and passes the path and the target's value on. */
function useCardDrops(onDrop: (path: string, value: string) => void): void {
  const latest = useRef(onDrop)
  latest.current = onDrop
  useEffect(() => monitorForElements({
    canMonitor: ({ source }) => source.data.type === 'base-card',
    onDrop: ({ source, location }) => {
      const target = location.current.dropTargets[0]
      if (!target || target.data.type !== 'base-drop') return
      latest.current(String(source.data.path), String(target.data.value))
    },
  }), [])
}

function DropZone(props: { value: string; className: string; testId: string; children: React.ReactNode; label?: string }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!element) return
    return combine(dropTargetForElements({
      element,
      getData: () => ({ type: 'base-drop', value: props.value }),
      canDrop: ({ source }) => source.data.type === 'base-card',
      onDragEnter: () => setOver(true),
      onDragLeave: () => setOver(false),
      onDrop: () => setOver(false),
    }))
  }, [element, props.value])
  return <section ref={setElement} className={props.className} data-testid={props.testId} data-value={props.value} data-drop={over ? 'true' : 'false'} aria-label={props.label}>{props.children}</section>
}

function BoardLayout(props: { onNew: ((value: string) => void) | null; rows: BaseNote[]; view: BaseView; property: string; known: string[]; card: (row: BaseNote) => React.ReactNode; onMove: (path: string, value: string) => void }) {
  const columns = boardColumns(props.rows, props.view, props.property, props.known)
  useCardDrops((path, value) => {
    const row = props.rows.find((item) => item.path === path)
    const current = row ? displayValue(listOf(valueOf(row, props.property))[0] ?? '') || NO_VALUE : null
    if (current !== value) props.onMove(path, value)
  })
  return (
    <div className="board-scroll base-board-scroll">
      <div className="base-board" data-testid="base-board">
        {columns.map((column) => (
          <DropZone key={column.value} value={column.value} className="column base-column" testId="base-column">
            <header className="column-head">
              <span className="base-chip" data-tone={column.value === NO_VALUE ? 'none' : toneOf(column.value)}>{labelOf(column.value)}</span>
              <span className="column-count">{column.rows.length}</span>
            </header>
            <div className="column-cards">{column.rows.map(props.card)}</div>
            {props.onNew ? <button type="button" className="base-new" data-testid="base-new" onClick={() => props.onNew?.(column.value)}>New</button> : null}
          </DropZone>
        ))}
      </div>
    </div>
  )
}

function CalendarLayout(props: { onNew: ((day: string) => void) | null; rows: BaseNote[]; view: BaseView; property: string; card: (row: BaseNote) => React.ReactNode; onMode: (mode: 'month' | 'week') => void; onMove: (path: string, day: string | null) => void }) {
  const today = todayKey()
  const [anchor, setAnchor] = useState(today)
  const mode = props.view.calendarMode
  const weeks = calendarWeeks(anchor, mode)
  const { days, undated } = rowsByDay(props.rows, props.property)
  useCardDrops((path, value) => {
    const row = props.rows.find((item) => item.path === path)
    const current = row ? dayOf(valueOf(row, props.property)) : null
    const next = value === NO_VALUE ? null : value
    if (current !== next) props.onMove(path, next)
  })
  const month = anchor.slice(0, 7)
  const title = mode === 'month'
    ? `${MONTHS[Number(anchor.slice(5, 7)) - 1]} ${anchor.slice(0, 4)}`
    : `${Number(weeks[0]![0]!.slice(8))} ${MONTHS[Number(weeks[0]![0]!.slice(5, 7)) - 1]!.slice(0, 3)} – ${Number(weeks[0]![6]!.slice(8))} ${MONTHS[Number(weeks[0]![6]!.slice(5, 7)) - 1]!.slice(0, 3)}`
  const step = (direction: 1 | -1): void => {
    if (mode === 'week') {
      setAnchor(addDays(anchor, 7 * direction))
      return
    }
    const date = new Date(`${month}-01T00:00:00Z`)
    date.setUTCMonth(date.getUTCMonth() + direction)
    setAnchor(date.toISOString().slice(0, 10))
  }
  return (
    <div className="base-calendar-wrap">
      <div className="base-calendar-head">
        <h2 className="base-calendar-title" data-testid="base-calendar-title">{title}</h2>
        <div className="base-calendar-nav">
          <button type="button" className="base-quiet" aria-label="Back" onClick={() => step(-1)}>‹</button>
          <button type="button" className="base-quiet" onClick={() => setAnchor(today)}>Today</button>
          <button type="button" className="base-quiet" aria-label="Forward" onClick={() => step(1)}>›</button>
          <span className="base-calendar-gap" />
          <button type="button" className="base-quiet" aria-pressed={mode === 'month'} onClick={() => props.onMode('month')}>Month</button>
          <button type="button" className="base-quiet" aria-pressed={mode === 'week'} onClick={() => props.onMode('week')}>Week</button>
        </div>
      </div>
      <div className={`base-calendar base-calendar-${mode}`} data-testid="base-calendar">
        {WEEKDAYS.map((day) => <div key={day} className="base-weekday">{day}</div>)}
        {weeks.flat().map((day) => (
          <DropZone key={day} value={day} className={`base-day ${mode === 'month' && day.slice(0, 7) !== month ? 'base-day-out' : ''} ${day === today ? 'base-day-today' : ''}`} testId="base-day" label={day}>
            <span className="base-day-head">
              {props.onNew ? <button type="button" className="base-day-new" aria-label={`New page on ${day}`} onClick={() => props.onNew?.(day)}>+</button> : null}
              <span className="base-day-number">{Number(day.slice(8))}</span>
            </span>
            <div className="base-day-cards">{(days.get(day) ?? []).map(props.card)}</div>
          </DropZone>
        ))}
      </div>
      <DropZone value={NO_VALUE} className="base-undated" testId="base-undated">
        <h2 className="group-title">No date<span className="muted"> {undated.length}</span></h2>
        <div className="base-cards">{undated.map(props.card)}</div>
      </DropZone>
    </div>
  )
}

/** A list cell: the values it has as chips that come off with a click, the column's other values to add, and a line for a new one. */
function ListEditor(props: { choices: string[]; initial: string[]; onCommit: (value: string[]) => void; onCancel: () => void }) {
  const [value, setValue] = useState(props.initial)
  const [draft, setDraft] = useState('')
  const box = useRef<HTMLDivElement | null>(null)
  const input = useRef<HTMLInputElement | null>(null)
  const done = useRef(false)
  useEffect(() => input.current?.focus(), [])
  const finish = (next: string[]): void => {
    if (done.current) return
    done.current = true
    props.onCommit(next)
  }
  const toggle = (item: string): void => {
    setValue((current) => (current.includes(item) ? current.filter((entry) => entry !== item) : [...current, item]))
    input.current?.focus()
  }
  const others = props.choices.filter((item) => !value.includes(item) && item.toLowerCase().includes(draft.trim().toLowerCase()))
  return (
    <div
      ref={box}
      className="base-list-editor"
      data-testid="base-list-editor"
      onBlur={(event) => {
        if (box.current && event.relatedTarget instanceof Node && box.current.contains(event.relatedTarget)) return
        finish(draft.trim() ? [...value, draft.trim()] : value)
      }}
    >
      <div className="base-chips">
        {value.map((item) => (
          <button key={item} type="button" className="base-chip base-chip-on" data-tone={toneOf(item)} title="Remove" onClick={() => toggle(item)}>{item} ×</button>
        ))}
        <input
          ref={input}
          className="base-list-input"
          data-testid="base-list-input"
          value={draft}
          placeholder={value.length === 0 ? 'Add' : ''}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              const item = draft.trim()
              if (item.length === 0) finish(value)
              else if (!value.includes(item)) {
                setValue([...value, item])
                setDraft('')
              }
            } else if (event.key === 'Escape') {
              event.preventDefault()
              done.current = true
              props.onCancel()
            } else if (event.key === 'Backspace' && draft.length === 0 && value.length > 0) {
              setValue(value.slice(0, -1))
            }
          }}
        />
      </div>
      {others.length > 0 ? (
        <div className="base-chips base-list-choices">
          {others.map((item) => <button key={item} type="button" className="base-chip" data-tone={toneOf(item)} onClick={() => toggle(item)}>{item}</button>)}
        </div>
      ) : null}
    </div>
  )
}

/** The editor a cell opens: a list of the values the column already has (and a free line), a date, a number, or text. */
function CellEditor(props: { kind: PropertyKind; choices: string[]; initial: string; onCommit: (value: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(props.initial)
  const [free, setFree] = useState(props.kind !== 'choice')
  const ref = useRef<HTMLInputElement | HTMLSelectElement | null>(null)
  const done = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    if (ref.current instanceof HTMLInputElement) ref.current.select()
  }, [free])
  const finish = (next: string): void => {
    if (done.current) return
    done.current = true
    props.onCommit(next)
  }
  const keys = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(value)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      done.current = true
      props.onCancel()
    }
  }
  if (!free) {
    return (
      <select
        ref={(node) => { ref.current = node }}
        className="base-cell-input"
        data-testid="base-cell-select"
        value={props.choices.includes(value) ? value : '\u0000other'}
        onChange={(event) => {
          if (event.target.value === '\u0000other') {
            setFree(true)
            return
          }
          setValue(event.target.value)
          finish(event.target.value)
        }}
        onBlur={() => finish(value)}
        onKeyDown={keys}
      >
        {!props.choices.includes(value) && value.length > 0 ? <option value="\u0000other">{value}</option> : null}
        {props.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        <option value="\u0000other">Other…</option>
      </select>
    )
  }
  return (
    <input
      ref={(node) => { ref.current = node }}
      className="base-cell-input"
      data-testid="base-cell-input"
      type={props.kind === 'date' ? 'date' : props.kind === 'number' ? 'number' : 'text'}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={keys}
    />
  )
}
