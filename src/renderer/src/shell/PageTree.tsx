import type { PageNode } from '../../../domain/pages'
import type { SidebarDrop, SidebarList, SidebarRow } from '../../../shared/place'
import { Sortable } from './Sortable'
import { ChevronIcon, NoteIcon, PlusIcon } from './icons'

/** A project's pages as a tree: a page and its folder are one row; + on a row adds a page inside it. */
export function PageTree(props: {
  pages: readonly PageNode[]
  /** The page these lie in. */
  list: Extract<SidebarList, { kind: 'pages' }>
  open: ReadonlySet<string>
  selectedPath: string | null
  onToggle: (notePath: string) => void
  onOpen: (page: PageNode) => void
  onAdd: (parent: PageNode) => void
  onDrop: (row: SidebarRow, drop: SidebarDrop) => void
  nested?: boolean
}) {
  if (props.pages.length === 0) return null
  return (
    <ul className={props.nested ? 'tree tree-nested' : 'tree'} data-testid={props.nested ? undefined : 'page-tree'}>
      {props.pages.map((page) => {
        const open = props.open.has(page.notePath)
        const current = props.selectedPath !== null && (props.selectedPath === page.notePath || props.selectedPath === page.folderPath)
        const inside: SidebarList = { kind: 'pages', projectId: props.list.projectId, parent: page.notePath, folder: page.folderPath }
        return (
          <Sortable
            key={page.notePath}
            as="li"
            item={{ list: props.list, id: page.notePath, path: page.notePath, kind: 'page' }}
            into={inside}
            path={page.hasNote ? page.notePath : undefined}
            rowClass="tree-row page-row"
            onDrop={props.onDrop}
            row={<>
              {page.children.length > 0 ? (
                <button type="button" className="chevron" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} ${page.title}`} onClick={() => props.onToggle(page.notePath)}>
                  <ChevronIcon expanded={open} />
                </button>
              ) : (
                <span className="chevron-spacer" />
              )}
              <button
                type="button"
                className="tree-button"
                data-testid="page-row"
                data-page={page.title}
                aria-current={current ? 'page' : undefined}
                onClick={() => props.onOpen(page)}
              >
                <NoteIcon />
                <span className="tree-label">{page.title}</span>
              </button>
              <button type="button" className="icon-button page-add" data-testid="page-add" title="Add a page inside" aria-label={`Add a page inside ${page.title}`} onClick={() => props.onAdd(page)}>
                <PlusIcon />
              </button>
            </>}
          >
            {open ? <PageTree {...props} pages={page.children} list={inside} nested /> : null}
          </Sortable>
        )
      })}
    </ul>
  )
}
