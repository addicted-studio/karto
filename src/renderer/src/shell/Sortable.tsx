import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import { draggable, dropTargetForElements, type ElementDropTargetEventBasePayload } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SidebarDrop, SidebarList, SidebarRow } from '../../../shared/place'

/** Where a dragged note's path is for the canvas and the pocket, which take notes from the sidebar. */
const PATH_TYPE = 'application/x-karto-path'
/** The part of a row, from its top and from its bottom, that means "beside it" rather than "inside". */
const RIM = 0.28

type Mark = 'top' | 'bottom' | 'into'

/** What a drop here would do: null when the row may not land here. */
function dropOn(row: SidebarRow, target: SidebarRow, into: SidebarList | null, y: number, box: DOMRect, block: DOMRect): { mark: Mark; drop: SidebarDrop } | null {
  if (row.id === target.id && row.kind === target.kind) return null
  // Not into itself: neither its own row nor anything that lies inside it.
  const folder = row.kind === 'page' ? row.path.replace(/\.md$/i, '') : row.path
  if (row.kind !== 'project' && target.path.startsWith(`${folder}/`)) return null
  if (row.kind === 'project') {
    const edge = y < block.top + block.height / 2 ? 'top' : 'bottom'
    return { mark: edge, drop: { list: target.list, at: { target: target.id, edge } } }
  }
  // Only notes show among pages.
  if (row.kind === 'file' && target.list.kind !== 'folder') return null
  if (target.kind === 'project') return into ? { mark: 'into', drop: { list: into, at: null } } : null
  const part = (y - box.top) / Math.max(1, box.height)
  const open = block.bottom > box.bottom + 1
  if (into && part >= RIM && part <= (open ? 1 : 1 - RIM)) return { mark: 'into', drop: { list: into, at: null } }
  const edge = part < (into ? RIM : 0.5) ? 'top' : 'bottom'
  return { mark: edge, drop: { list: target.list, at: { target: target.id, edge } } }
}

/**
 * A sidebar row that is dragged beside another row, in its own list or a different one, or inside a project, a page
 * or a folder (`into`). The row is what is dragged; the whole block, with what is open inside it, takes drops. Of the
 * blocks under the pointer the innermost decides. A note's path goes along for the canvas and the pocket.
 */
export function Sortable(props: {
  as: 'li' | 'div'
  item: SidebarRow
  into: SidebarList | null
  /** The note itself, for the canvas and the pocket. */
  path?: string
  rowClass: string
  row: ReactNode
  children?: ReactNode
  onDrop: (row: SidebarRow, drop: SidebarDrop) => void
}) {
  const block = useRef<HTMLElement | null>(null)
  const row = useRef<HTMLDivElement | null>(null)
  const latest = useRef(props)
  latest.current = props
  const [dragging, setDragging] = useState(false)
  const [mark, setMark] = useState<Mark | null>(null)
  useEffect(() => {
    if (!block.current || !row.current) return
    const rowElement = row.current
    const show = ({ self, location }: ElementDropTargetEventBasePayload): void =>
      setMark(location.current.dropTargets[0]?.element === self.element ? (self.data.found as ReturnType<typeof dropOn>)?.mark ?? null : null)
    return combine(
      draggable({
        element: rowElement,
        getInitialData: () => ({ type: 'sidebar', row: latest.current.item }),
        getInitialDataForExternal: () => (latest.current.path ? { [PATH_TYPE]: latest.current.path } : {}),
        onDragStart: () => setDragging(true),
        onDrop: () => setDragging(false),
      }),
      dropTargetForElements({
        element: block.current,
        // Projects are ordered among themselves: over the pages of an open one the project's own block answers.
        canDrop: ({ source }) => source.data.type === 'sidebar' && ((source.data.row as SidebarRow).kind !== 'project' || latest.current.item.kind === 'project'),
        getData: ({ input, element, source }) => ({
          found: dropOn(source.data.row as SidebarRow, latest.current.item, latest.current.into, input.clientY, rowElement.getBoundingClientRect(), element.getBoundingClientRect()),
        }),
        onDropTargetChange: show,
        onDrag: show,
        onDragLeave: () => setMark(null),
        onDrop: ({ source, self, location }) => {
          setMark(null)
          const found = self.data.found as ReturnType<typeof dropOn>
          if (found && location.current.dropTargets[0]?.element === self.element) latest.current.onDrop(source.data.row as SidebarRow, found.drop)
        },
      }),
    )
  }, [])
  const Block = props.as
  return (
    <Block ref={(node: HTMLElement | null) => { block.current = node }} className="sortable" data-mark={mark ?? undefined} data-dragging={dragging ? 'true' : undefined}>
      <div ref={row} className={props.rowClass}>{props.row}</div>
      {props.children}
    </Block>
  )
}
