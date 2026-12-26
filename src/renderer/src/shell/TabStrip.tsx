import { combine } from '@atlaskit/pragmatic-drag-and-drop/combine'
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter'
import { useEffect, useRef, useState } from 'react'
import type { PlaceTarget } from '../../../shared/place'

export interface TabView {
  id: string
  label: string
  /** The whole path, for the tooltip. */
  title: string
}

/** The open tabs over the page, in the strip that drags the window. Not drawn while there is only one. */
export function TabStrip(props: { tabs: readonly TabView[]; active: string; onOpen: (id: string) => void; onClose: (id: string) => void; onPlace: (id: string, at: PlaceTarget) => void; onNew: () => void }) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [props.active, props.tabs.length])
  return (
    <div className="tab-strip" data-testid="tab-strip">
      <div className="tab-list" role="tablist" aria-label="Tabs" ref={strip}>
        {props.tabs.map((tab) => <TabItem key={tab.id} tab={tab} active={tab.id === props.active} onOpen={props.onOpen} onClose={props.onClose} onPlace={props.onPlace} />)}
      </div>
      <button type="button" className="tab-new" data-testid="tab-new" title="New tab  ⌘T" aria-label="New tab" onClick={props.onNew}>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M6 2v8M2 6h8" /></svg>
      </button>
    </div>
  )
}

function TabItem(props: { tab: TabView; active: boolean; onOpen: (id: string) => void; onClose: (id: string) => void; onPlace: (id: string, at: PlaceTarget) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const [mark, setMark] = useState<'top' | 'bottom' | null>(null)
  const [dragging, setDragging] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const edge = (x: number): 'top' | 'bottom' => {
      const box = element.getBoundingClientRect()
      return x < box.left + box.width / 2 ? 'top' : 'bottom'
    }
    return combine(
      draggable({ element, getInitialData: () => ({ type: 'tab', id: latest.current.tab.id }), onDragStart: () => setDragging(true), onDrop: () => setDragging(false) }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) => source.data.type === 'tab' && source.data.id !== latest.current.tab.id,
        getData: ({ input }) => ({ edge: edge(input.clientX) }),
        onDrag: ({ self }) => setMark(self.data.edge as 'top' | 'bottom'),
        onDragLeave: () => setMark(null),
        onDrop: ({ source, self }) => {
          setMark(null)
          latest.current.onPlace(source.data.id as string, { target: latest.current.tab.id, edge: self.data.edge as 'top' | 'bottom' })
        },
      }),
    )
  }, [])
  return (
    <div
      ref={ref}
      className="tab"
      role="tab"
      tabIndex={props.active ? 0 : -1}
      aria-selected={props.active}
      data-testid="tab"
      data-tab-id={props.tab.id}
      data-mark={mark ?? undefined}
      data-dragging={dragging ? 'true' : undefined}
      title={props.tab.title}
      onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
      onClick={() => props.onOpen(props.tab.id)}
      onAuxClick={(event) => { if (event.button === 1) props.onClose(props.tab.id) }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); props.onOpen(props.tab.id) }
      }}
    >
      <span className="tab-label">{props.tab.label}</span>
      <button type="button" className="tab-close" data-testid="tab-close" tabIndex={-1} aria-label={`Close ${props.tab.label}`} title="Close  ⌘W" onClick={(event) => { event.stopPropagation(); props.onClose(props.tab.id) }}>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="m2 2 6 6M8 2 2 8" /></svg>
      </button>
    </div>
  )
}
