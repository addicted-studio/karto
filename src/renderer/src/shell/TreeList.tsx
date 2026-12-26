import type { DirectoryResult, TreeEntry } from '../../../shared/ipc'
import type { SidebarDrop, SidebarRow } from '../../../shared/place'
import { entryLabel } from '../../../shared/note-label'
import { ChevronIcon, FileIcon, FolderIcon, NoteIcon } from './icons'
import { Sortable } from './Sortable'

/** A folder's files as a tree. With `entries` it starts from those instead of a folder's own list. */
export function TreeList(props: {
  entries?: readonly TreeEntry[]
  /** The folder the entries lie in is told beside the list already. */
  plain?: boolean
  /** Paths shown elsewhere: left out here. */
  hidden?: ReadonlySet<string>
  parent: string
  listings: Readonly<Record<string, DirectoryResult>>
  expanded: ReadonlySet<string>
  selectedPath: string | null
  onToggle: (relativePath: string) => void
  onOpen: (entry: TreeEntry) => void
  /** With it the rows can be dragged into another order or another folder. */
  onDrop?: (row: SidebarRow, drop: SidebarDrop) => void
}) {
  const listing: DirectoryResult | undefined = props.entries ? { ok: true, relativePath: props.parent, entries: [...props.entries], code: 'ok', message: null } : props.listings[props.parent]
  if (!listing) return <p className="section-hint">Loading…</p>
  if (!listing.ok) return <p className="section-hint">{listing.message ?? 'This folder could not be read'}</p>
  const entries = listing.entries.filter((entry) => !props.hidden?.has(entry.relativePath))
  if (entries.length === 0) {
    return <p className="section-hint">{props.parent === '' ? 'This folder is empty' : 'Empty folder'}</p>
  }
  return (
    <ul className={props.parent === '' ? 'tree' : 'tree tree-nested'}>
      {entries.map((entry) => {
        const open = props.expanded.has(entry.relativePath)
        const row = (
            <>
              {entry.kind === 'directory' ? (
                <button
                  type="button"
                  className="chevron"
                  aria-expanded={open}
                  aria-label={`${open ? 'Collapse' : 'Expand'} ${entry.name}`}
                  onClick={() => props.onToggle(entry.relativePath)}
                >
                  <ChevronIcon expanded={open} />
                </button>
              ) : (
                <span className="chevron-spacer" />
              )}
              <button
                type="button"
                className="tree-button"
                data-entry={entry.name}
                aria-current={props.selectedPath === entry.relativePath ? 'page' : undefined}
                draggable={props.onDrop ? undefined : entry.kind === 'note'}
                onDragStart={props.onDrop ? undefined : (event) => {
                  event.dataTransfer.setData('application/x-karto-path', entry.relativePath)
                  event.dataTransfer.effectAllowed = 'copy'
                }}
                onClick={() => props.onOpen(entry)}
              >
                {entry.kind === 'directory' ? <FolderIcon /> : entry.kind === 'note' ? <NoteIcon /> : <FileIcon />}
                <span className="tree-label">{entryLabel(entry.name, entry.kind)}</span>
                {props.entries && !props.plain && entry.relativePath.includes('/') ? <span className="tree-parent">{entry.relativePath.slice(0, entry.relativePath.lastIndexOf('/'))}</span> : null}
              </button>
            </>
        )
        const inside = entry.kind === 'directory' && open ? (
              <TreeList
                parent={entry.relativePath}
                hidden={props.hidden}
                listings={props.listings}
                expanded={props.expanded}
                selectedPath={props.selectedPath}
                onToggle={props.onToggle}
                onOpen={props.onOpen}
                onDrop={props.onDrop}
              />
        ) : null
        return props.onDrop ? (
          <Sortable key={entry.relativePath} as="li" item={{ list: { kind: 'folder', folder: props.parent }, id: entry.name, path: entry.relativePath, kind: entry.kind }} into={entry.kind === 'directory' ? { kind: 'folder', folder: entry.relativePath } : null} path={entry.kind === 'note' ? entry.relativePath : undefined} rowClass="tree-row" row={row} onDrop={props.onDrop}>
            {inside}
          </Sortable>
        ) : (
          <li key={entry.relativePath}>
            <div className="tree-row">{row}</div>
            {inside}
          </li>
        )
      })}
    </ul>
  )
}
