/**
 * A `.canvas` file as an infinite board: cards (text, notes and tasks from the folder, links, groups) and the
 * lines between them. Karto's own engine: cards are DOM, lines are SVG, the world is one transformed layer.
 *
 * Mouse: drag a card to move it, its corner to resize, a side dot to connect (dropped on nothing it makes a
 * child there); drag the background to pan, scroll to pan, pinch or ⌘-scroll to zoom; double-click the
 * background for a card, a card to edit it, a note or task to open it.
 * Keys, as in every mind-map tool: Tab adds a child, Enter a sibling, typing happens in the card, Backspace
 * removes, ⌘Z undoes.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { screenView } from '../shell/screen-view'
import { holdDraft } from '../shell/unsaved'
import {
  addChild,
  addEdge,
  addFileNode,
  addSibling,
  addTextNode,
  bounds,
  CANVAS_COLORS,
  edgePath,
  emptyCanvas,
  FILE_SIZE,
  freeSpot,
  layoutTree,
  moveNodes,
  parseCanvas,
  patchNode,
  removeEdges,
  removeNodes,
  resizeNode,
  serializeCanvas,
  TEXT_SIZE,
  type CanvasDoc,
  type CanvasNode,
} from '../../../domain/canvas'
import { PRIORITY_LABEL, STATUS_LABEL, type RevisionStamp } from '../../../shared/tasks'
import { MarkdownPreview } from '../editor/preview'
import { CanvasMedia, fileKind, inlineAsset } from './CanvasMedia'
import { useWorkspaceActions } from '../tasks/context'

interface View {
  x: number
  y: number
  scale: number
}

type Gesture =
  | { kind: 'pan'; startX: number; startY: number; viewX: number; viewY: number; moved: boolean }
  | { kind: 'move'; ids: string[]; lastX: number; lastY: number; moved: boolean; before: CanvasDoc }
  | { kind: 'resize'; id: string; startX: number; startY: number; width: number; height: number; before: CanvasDoc }
  | { kind: 'connect'; from: string; x: number; y: number }

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error'

const SAVE_QUIET_MS = 500
export const CANVAS_DRAG_TYPE = 'application/x-karto-path'

export function CanvasScreen(props: { relativePath: string; tick: number; onOpenPath: (relativePath: string) => void; onOpenLink: (target: string, fromPath: string) => void }) {
  const workspace = useWorkspaceActions()
  const [doc, setDoc] = useState<CanvasDoc>(emptyCanvas())
  const [loaded, setLoaded] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [view, setView] = useState<View>({ x: 80, y: 80, scale: 1 })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [connecting, setConnecting] = useState<{ from: string; x: number; y: number } | null>(null)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [picker, setPicker] = useState(false)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const docRef = useRef(doc)
  const viewRef = useRef(view)
  const revisionRef = useRef<RevisionStamp | null>(null)
  const savedTextRef = useRef('')
  const gestureRef = useRef<Gesture | null>(null)
  const undoRef = useRef<CanvasDoc[]>([])
  const redoRef = useRef<CanvasDoc[]>([])
  const timerRef = useRef<number | null>(null)
  const fittedRef = useRef(false)
  const pathRef = useRef(props.relativePath)
  const chainRef = useRef<Promise<void>>(Promise.resolve())
  const memory = useRef(screenView()).current
  docRef.current = doc
  viewRef.current = view

  /* ---------- load, save ---------- */

  const adopt = useCallback((text: string, revision: RevisionStamp | null): void => {
    const parsed = parseCanvas(text)
    if (!parsed.ok) {
      setProblem(parsed.message)
      setLoaded(true)
      return
    }
    setProblem(null)
    setDoc(parsed.doc)
    revisionRef.current = revision
    savedTextRef.current = serializeCanvas(parsed.doc)
    setLoaded(true)
    setSaveState('idle')
  }, [])

  useEffect(() => {
    let cancelled = false
    fittedRef.current = false
    undoRef.current = []
    redoRef.current = []
    setLoaded(false)
    setSelected(new Set())
    setEditing(null)
    void window.flow?.readCanvas(props.relativePath).then((result) => {
      if (cancelled) return
      if (!result.ok || result.text === null) {
        setProblem(result.message ?? 'This canvas could not be read')
        setLoaded(true)
        return
      }
      adopt(result.text, result.revision)
    })
    return () => {
      cancelled = true
    }
  }, [props.relativePath, adopt])

  // The file changed on disk (another app, an agent): take it when nothing here is unsaved.
  useEffect(() => {
    if (!loaded || props.tick === 0) return
    let cancelled = false
    void window.flow?.readCanvas(props.relativePath).then((result) => {
      if (cancelled || !result.ok || result.text === null || !result.revision) return
      if (revisionRef.current && result.revision.sha256 === revisionRef.current.sha256) return
      if (serializeCanvas(docRef.current) !== savedTextRef.current) return
      adopt(result.text, result.revision)
    })
    return () => {
      cancelled = true
    }
  }, [props.tick, props.relativePath, loaded, adopt])

  const writeNow = useCallback(async (): Promise<void> => {
    const flow = window.flow
    const expected = revisionRef.current
    if (!flow || !expected) return
    const text = serializeCanvas(docRef.current)
    if (text === savedTextRef.current) {
      setSaveState('saved')
      return
    }
    setSaveState('saving')
    const result = await flow.saveCanvas({ relativePath: pathRef.current, text, expected })
    if (result.ok && result.revision) {
      revisionRef.current = result.revision
      savedTextRef.current = text
      setSaveState(serializeCanvas(docRef.current) === text ? 'saved' : 'dirty')
      return
    }
    if (result.code === 'conflict') {
      setSaveState('conflict')
      return
    }
    setSaveState('error')
    setProblem(result.message ?? 'The canvas could not be saved')
  }, [])

  // One save after another: the second needs the revision the first one brings.
  const save = useCallback((): Promise<void> => {
    const run = chainRef.current.then(writeNow)
    chainRef.current = run.catch(() => undefined)
    return run
  }, [writeNow])

  // Written before the shell shows another screen; when it cannot be, the canvas stays in front.
  useEffect(() => holdDraft({
    dirty: () => revisionRef.current !== null && serializeCanvas(docRef.current) !== savedTextRef.current,
    flush: save,
    discard: () => { savedTextRef.current = serializeCanvas(docRef.current) },
    moved: (mapped) => { pathRef.current = mapped(pathRef.current) },
  }), [save])

  useEffect(() => {
    if (!loaded || problem) return
    if (serializeCanvas(doc) === savedTextRef.current) {
      // Back to what is on disk (an undo, a move there and back): nothing to save, and say so.
      setSaveState((state) => (state === 'dirty' ? 'saved' : state))
      return
    }
    setSaveState((state) => (state === 'conflict' ? state : 'dirty'))
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      if (gestureRef.current === null) void save()
    }, SAVE_QUIET_MS)
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [doc, loaded, problem, save])

  // Leaving the canvas with something unsaved: save it on the way out.
  useEffect(() => () => {
    if (serializeCanvas(docRef.current) !== savedTextRef.current) void save()
  }, [save])

  /* ---------- edits with undo ---------- */

  /** Sets the document now, not at the next render: two edits in one event must build on one another. */
  const put = useCallback((next: CanvasDoc): void => {
    docRef.current = next
    setDoc(next)
  }, [])

  const commit = useCallback((next: CanvasDoc, before: CanvasDoc = docRef.current): void => {
    if (next === before) return
    undoRef.current = [...undoRef.current.slice(-99), before]
    redoRef.current = []
    put(next)
  }, [put])

  const undo = useCallback((): void => {
    const previous = undoRef.current.pop()
    if (!previous) return
    redoRef.current.push(docRef.current)
    put(previous)
    setEditing(null)
  }, [put])

  const redo = useCallback((): void => {
    const next = redoRef.current.pop()
    if (!next) return
    undoRef.current.push(docRef.current)
    put(next)
  }, [put])

  /* ---------- view ---------- */

  const toWorld = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const rect = stageRef.current?.getBoundingClientRect()
    const current = viewRef.current
    return { x: (clientX - (rect?.left ?? 0) - current.x) / current.scale, y: (clientY - (rect?.top ?? 0) - current.y) / current.scale }
  }, [])

  const fit = useCallback((): void => {
    const stage = stageRef.current
    const box = bounds(docRef.current)
    if (!stage) return
    if (!box) {
      setView({ x: stage.clientWidth / 2 - TEXT_SIZE.width / 2, y: stage.clientHeight / 3, scale: 1 })
      return
    }
    const pad = 60
    const scale = Math.min(1.25, Math.max(0.2, Math.min((stage.clientWidth - pad * 2) / Math.max(1, box.width), (stage.clientHeight - pad * 2) / Math.max(1, box.height))))
    setView({ scale, x: (stage.clientWidth - box.width * scale) / 2 - box.x * scale, y: (stage.clientHeight - box.height * scale) / 2 - box.y * scale })
  }, [])

  useEffect(() => {
    if (loaded && !fittedRef.current) {
      fittedRef.current = true
      const kept = memory.kept as Partial<View> | undefined
      if (kept && [kept.x, kept.y, kept.scale].every((value) => typeof value === 'number' && Number.isFinite(value))) setView(kept as View)
      else fit()
    }
  }, [loaded, fit])

  // The place on the canvas, for coming back to this tab.
  useEffect(() => {
    if (fittedRef.current) memory.kept = view
  }, [view])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const wheel = (event: WheelEvent): void => {
      if ((event.target as HTMLElement).closest('.canvas-node-editor, .canvas-picker')) return
      event.preventDefault()
      const current = viewRef.current
      if (event.ctrlKey || event.metaKey) {
        const rect = stage.getBoundingClientRect()
        const px = event.clientX - rect.left
        const py = event.clientY - rect.top
        const scale = Math.min(3, Math.max(0.15, current.scale * Math.exp(-event.deltaY * 0.01)))
        // Zoom around the pointer: the world point under it stays put.
        setView({ scale, x: px - ((px - current.x) * scale) / current.scale, y: py - ((py - current.y) * scale) / current.scale })
        return
      }
      setView({ ...current, x: current.x - event.deltaX, y: current.y - event.deltaY })
    }
    stage.addEventListener('wheel', wheel, { passive: false })
    return () => stage.removeEventListener('wheel', wheel)
  }, [loaded])

  /* ---------- pointer ---------- */

  const nodeAt = (target: EventTarget | null): string | null => (target as HTMLElement | null)?.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? null

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('.canvas-node-editor, .canvas-toolbar, .canvas-picker, .canvas-edge-label-input')) return
    const stage = stageRef.current
    if (!stage) return
    const id = nodeAt(target)
    const handle = target.closest<HTMLElement>('[data-handle]')?.dataset.handle
    if (id && handle === 'resize') {
      const node = docRef.current.nodes.find((item) => item.id === id)
      if (!node) return
      gestureRef.current = { kind: 'resize', id, startX: event.clientX, startY: event.clientY, width: node.width, height: node.height, before: docRef.current }
      stage.setPointerCapture(event.pointerId)
      event.preventDefault()
      return
    }
    if (id && handle === 'connect') {
      const point = toWorld(event.clientX, event.clientY)
      gestureRef.current = { kind: 'connect', from: id, x: point.x, y: point.y }
      setConnecting({ from: id, x: point.x, y: point.y })
      stage.setPointerCapture(event.pointerId)
      event.preventDefault()
      return
    }
    const edgeId = target.closest<SVGElement>('[data-edge-id]')?.dataset.edgeId
    if (edgeId) {
      setSelectedEdge(edgeId)
      setSelected(new Set())
      setEditing(null)
      stage.focus()
      return
    }
    if (id) {
      if (editing && editing !== id) setEditing(null)
      let next: ReadonlySet<string>
      if (event.shiftKey) {
        const toggled = new Set(selected)
        if (toggled.has(id)) toggled.delete(id)
        else toggled.add(id)
        next = toggled
      } else {
        next = selected.has(id) ? selected : new Set([id])
      }
      setSelected(next)
      setSelectedEdge(null)
      gestureRef.current = { kind: 'move', ids: [...next], lastX: event.clientX, lastY: event.clientY, moved: false, before: docRef.current }
      stage.setPointerCapture(event.pointerId)
      stage.focus()
      return
    }
    setEditing(null)
    gestureRef.current = { kind: 'pan', startX: event.clientX, startY: event.clientY, viewX: viewRef.current.x, viewY: viewRef.current.y, moved: false }
    stage.setPointerCapture(event.pointerId)
    stage.focus()
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const gesture = gestureRef.current
    if (!gesture) return
    const scale = viewRef.current.scale
    if (gesture.kind === 'pan') {
      const dx = event.clientX - gesture.startX
      const dy = event.clientY - gesture.startY
      if (Math.abs(dx) + Math.abs(dy) > 3) gesture.moved = true
      if (gesture.moved) setView({ ...viewRef.current, x: gesture.viewX + dx, y: gesture.viewY + dy })
      return
    }
    if (gesture.kind === 'move') {
      const dx = (event.clientX - gesture.lastX) / scale
      const dy = (event.clientY - gesture.lastY) / scale
      if (!gesture.moved && Math.abs(event.clientX - gesture.lastX) + Math.abs(event.clientY - gesture.lastY) < 3) return
      gesture.moved = true
      gesture.lastX = event.clientX
      gesture.lastY = event.clientY
      put(moveNodes(docRef.current, gesture.ids, dx, dy))
      return
    }
    if (gesture.kind === 'resize') {
      put(resizeNode(docRef.current, gesture.id, gesture.width + (event.clientX - gesture.startX) / scale, gesture.height + (event.clientY - gesture.startY) / scale))
      return
    }
    const point = toWorld(event.clientX, event.clientY)
    gesture.x = point.x
    gesture.y = point.y
    setConnecting({ from: gesture.from, x: point.x, y: point.y })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const gesture = gestureRef.current
    gestureRef.current = null
    if (!gesture) return
    stageRef.current?.releasePointerCapture(event.pointerId)
    if (gesture.kind === 'pan') {
      if (!gesture.moved) {
        setSelected(new Set())
        setSelectedEdge(null)
      }
      return
    }
    if (gesture.kind === 'move' || gesture.kind === 'resize') {
      const changed = gesture.kind === 'resize' || gesture.moved
      if (changed && docRef.current !== gesture.before) {
        undoRef.current = [...undoRef.current.slice(-99), gesture.before]
        redoRef.current = []
        // A gesture holds the save back; let it go now.
        put({ ...docRef.current })
      }
      return
    }
    setConnecting(null)
    const element = document.elementFromPoint(event.clientX, event.clientY)
    const over = nodeAt(element)
    if (over && over !== gesture.from) {
      commit(addEdge(docRef.current, gesture.from, over).doc)
      return
    }
    if (!over) {
      // Dropped on nothing: a new card there, connected, ready to type in.
      const point = toWorld(event.clientX, event.clientY)
      const added = addTextNode(docRef.current, { x: point.x - TEXT_SIZE.width / 2, y: point.y - TEXT_SIZE.height / 2 })
      commit(addEdge(added.doc, gesture.from, added.id).doc)
      setSelected(new Set([added.id]))
      setEditing(added.id)
    }
  }

  const onDoubleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    // The stage holds the pointer capture during a click, so the event's own target is the stage;
    // what was double-clicked is whatever lies under the pointer.
    const target = (document.elementFromPoint(event.clientX, event.clientY) ?? event.target) as HTMLElement
    if (target.closest('.canvas-node-editor, .canvas-toolbar, .canvas-picker, [data-handle]')) return
    const id = nodeAt(target)
    if (id) {
      const node = docRef.current.nodes.find((item) => item.id === id)
      if (!node) return
      if (node.type === 'file' && typeof node.file === 'string') props.onOpenPath(node.file)
      else if (node.type === 'link' && typeof node.url === 'string') props.onOpenLink(node.url, props.relativePath)
      else setEditing(id)
      return
    }
    if (target.closest('[data-edge-id]')) return
    const point = toWorld(event.clientX, event.clientY)
    const added = addTextNode(docRef.current, { x: point.x - TEXT_SIZE.width / 2, y: point.y - TEXT_SIZE.height / 2 })
    commit(added.doc)
    setSelected(new Set([added.id]))
    setEditing(added.id)
  }

  /* ---------- keys ---------- */

  const only = selected.size === 1 ? [...selected][0]! : null

  const grow = (how: 'child' | 'sibling', from: string): void => {
    const result = how === 'child' ? addChild(docRef.current, from) : addSibling(docRef.current, from)
    if (!result.id) return
    commit(result.doc)
    setSelected(new Set([result.id]))
    setEditing(result.id)
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (editing || (event.target as HTMLElement).closest('input, textarea')) return
    const mod = event.metaKey || event.ctrlKey
    if (mod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redo()
      else undo()
      return
    }
    if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      setSelected(new Set(docRef.current.nodes.map((node) => node.id)))
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      if (selectedEdge) {
        commit(removeEdges(docRef.current, [selectedEdge]))
        setSelectedEdge(null)
      } else if (selected.size > 0) {
        commit(removeNodes(docRef.current, [...selected]))
        setSelected(new Set())
      }
      return
    }
    if (event.key === 'Escape') {
      setSelected(new Set())
      setSelectedEdge(null)
      setPicker(false)
      return
    }
    if (!only) return
    if (event.key === 'Tab' && !event.ctrlKey) {
      event.preventDefault()
      grow('child', only)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const node = docRef.current.nodes.find((item) => item.id === only)
      if (event.shiftKey || !node) return
      grow('sibling', only)
      return
    }
    if (event.key === 'F2' || event.key === ' ') {
      event.preventDefault()
      const node = docRef.current.nodes.find((item) => item.id === only)
      if (node && (node.type === 'text' || node.type === 'group')) setEditing(only)
    }
  }

  /* ---------- drop from the sidebar ---------- */

  const onDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    const path = event.dataTransfer.getData(CANVAS_DRAG_TYPE)
    if (!path) return
    event.preventDefault()
    const point = toWorld(event.clientX, event.clientY)
    const added = addFileNode(docRef.current, { x: point.x - 130, y: point.y - 40, file: path })
    commit(added.doc)
    setSelected(new Set([added.id]))
  }

  /* ---------- render ---------- */

  const tasksByPath = useMemo(() => new Map((workspace.snapshot?.tasks ?? []).map((task) => [task.path, task])), [workspace.snapshot])
  const nodesById = useMemo(() => new Map(doc.nodes.map((node) => [node.id, node])), [doc])
  const name = props.relativePath.split('/').pop()?.replace(/\.canvas$/i, '') ?? props.relativePath
  const folder = props.relativePath.split('/').slice(0, -1)
  const statusLabel = saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'conflict' ? 'Conflict' : saveState === 'error' ? 'Not saved' : ''
  const selectedNode = only ? nodesById.get(only) ?? null : null
  const fromNode = connecting ? nodesById.get(connecting.from) ?? null : null

  const reloadFromDisk = async (): Promise<void> => {
    const result = await window.flow?.readCanvas(props.relativePath)
    if (result?.ok && result.text !== null) adopt(result.text, result.revision)
  }
  const keepMine = async (): Promise<void> => {
    const result = await window.flow?.readCanvas(props.relativePath)
    if (!result?.ok || !result.revision) return
    revisionRef.current = result.revision
    savedTextRef.current = result.text ?? ''
    await save()
  }

  const addCard = (): void => {
    const stage = stageRef.current
    const point = stage ? toWorld(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2) : { x: 0, y: 0 }
    // In the middle of what is on screen, moved down past any card already there.
    const spot = freeSpot(docRef.current, { x: point.x - TEXT_SIZE.width / 2, y: point.y - TEXT_SIZE.height / 2, ...TEXT_SIZE })
    const added = addTextNode(docRef.current, spot)
    commit(added.doc)
    setSelected(new Set([added.id]))
    setEditing(added.id)
  }

  const addNote = (path: string): void => {
    const stage = stageRef.current
    const point = stage ? toWorld(stage.getBoundingClientRect().left + stage.clientWidth / 2, stage.getBoundingClientRect().top + stage.clientHeight / 2) : { x: 0, y: 0 }
    const spot = freeSpot(docRef.current, { x: point.x - FILE_SIZE.width / 2, y: point.y - FILE_SIZE.height / 2, ...FILE_SIZE })
    const added = addFileNode(docRef.current, { ...spot, file: path })
    commit(added.doc)
    setSelected(new Set([added.id]))
    setPicker(false)
    stageRef.current?.focus()
  }

  return (
    <div className="view canvas-view" data-testid="canvas">
      <header className="view-header canvas-header">
        <div>
          <p className="note-crumb">{[...folder, `${name}.canvas`].map((part, index) => <span key={`${part}:${index}`}>{part}</span>)}</p>
          <h1>{name}</h1>
        </div>
        <div className="canvas-tools">
          <span className="note-status" data-testid="canvas-status" data-state={saveState} aria-live="polite">{statusLabel}</span>
          <button type="button" className="button-secondary" data-testid="canvas-add-card" onClick={addCard}>+ Card</button>
          <div className="prop-picker">
            <button type="button" className="button-secondary" data-testid="canvas-add-note" aria-expanded={picker} onClick={() => setPicker((open) => !open)}>+ Note or task</button>
            {picker ? <NotePicker tasks={workspace.snapshot?.tasks ?? []} onPick={addNote} onClose={() => setPicker(false)} /> : null}
          </div>
          <button type="button" className="button-secondary" data-testid="canvas-tidy" title="Lay the trees out" onClick={() => commit(layoutTree(docRef.current))}>Tidy</button>
          <button type="button" className="button-secondary" data-testid="canvas-fit" title="Show everything" onClick={fit}>Fit</button>
          <span className="canvas-zoom" data-testid="canvas-zoom">{Math.round(view.scale * 100)}%</span>
        </div>
      </header>
      {problem ? <p className="banner" role="alert" data-testid="canvas-problem">{problem}</p> : null}
      {saveState === 'conflict' ? (
        <div className="banner canvas-conflict" role="alert" data-testid="canvas-conflict">
          <span>This canvas changed on disk while you were editing it</span>
          <button type="button" className="button-secondary" data-testid="canvas-reload" onClick={() => void reloadFromDisk()}>Take the file on disk</button>
          <button type="button" className="button-primary" data-testid="canvas-keep" onClick={() => void keepMine()}>Save mine</button>
        </div>
      ) : null}
      <div
        ref={stageRef}
        className="canvas-stage"
        data-testid="canvas-stage"
        data-nodes={doc.nodes.length}
        data-edges={doc.edges.length}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes(CANVAS_DRAG_TYPE)) event.preventDefault()
        }}
        onDrop={onDrop}
        style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.scale}px ${24 * view.scale}px` }}
      >
        <div className="canvas-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          <svg className="canvas-edges" width="1" height="1" aria-hidden="true">
            <defs>
              <marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
              </marker>
            </defs>
            {doc.edges.map((edge) => {
              const from = nodesById.get(edge.fromNode)
              const to = nodesById.get(edge.toNode)
              if (!from || !to) return null
              const path = edgePath(from, to, edge.fromSide, edge.toSide)
              return (
                <g key={edge.id} data-edge-id={edge.id} data-testid="canvas-edge" data-selected={selectedEdge === edge.id ? 'true' : 'false'} className={`canvas-edge ${colorClass(edge.color)}`}>
                  <path className="canvas-edge-hit" d={path.d} />
                  <path
                    className="canvas-edge-line"
                    d={path.d}
                    markerEnd={edge.toEnd === 'none' ? undefined : 'url(#canvas-arrow)'}
                    markerStart={edge.fromEnd === 'arrow' ? 'url(#canvas-arrow)' : undefined}
                  />
                  {edge.label ? <text className="canvas-edge-label" x={path.middle.x} y={path.middle.y - 6} textAnchor="middle">{edge.label}</text> : null}
                </g>
              )
            })}
            {connecting && fromNode ? <path className="canvas-edge-line canvas-edge-draft" d={edgePath(fromNode, { x: connecting.x, y: connecting.y, width: 0, height: 0 }).d} /> : null}
          </svg>
          {doc.nodes.map((node) => (
            <CanvasCard
              key={node.id}
              node={node}
              selected={selected.has(node.id)}
              editing={editing === node.id}
              task={node.type === 'file' && typeof node.file === 'string' ? tasksByPath.get(node.file) ?? null : null}
              onText={(text) => {
                if ((node.type === 'group' ? node.label ?? '' : node.text ?? '') !== text) commit(patchNode(docRef.current, node.id, node.type === 'group' ? { label: text } : { text }))
              }}
              onDone={(then) => {
                setEditing(null)
                stageRef.current?.focus()
                if (then) grow(then, node.id)
              }}
              onOpenLink={(target) => props.onOpenLink(target, props.relativePath)}
            />
          ))}
        </div>
        {selectedNode && !editing ? (
          <div className="canvas-toolbar" data-testid="canvas-toolbar" style={{ left: view.x + selectedNode.x * view.scale, top: view.y + selectedNode.y * view.scale - 40 }}>
            {CANVAS_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                className={`canvas-swatch canvas-color-${color.name}`}
                data-testid={`canvas-color-${color.name}`}
                aria-label={color.name}
                aria-pressed={selectedNode.color === color.id}
                onClick={() => commit(patchNode(docRef.current, selectedNode.id, { color: selectedNode.color === color.id ? undefined : color.id }))}
              />
            ))}
            <button type="button" className="canvas-tool" data-testid="canvas-child" title="Add a child (Tab)" onClick={() => grow('child', selectedNode.id)}>＋</button>
            <button type="button" className="canvas-tool" data-testid="canvas-delete" title="Delete (Backspace)" onClick={() => { commit(removeNodes(docRef.current, [selectedNode.id])); setSelected(new Set()) }}>✕</button>
          </div>
        ) : null}
        {loaded && doc.nodes.length === 0 && !problem ? (
          <p className="canvas-empty muted">Double-click for a card. Tab adds a child, Enter a sibling. Drag notes and tasks in</p>
        ) : null}
      </div>
    </div>
  )
}

function colorClass(color: unknown): string {
  if (typeof color !== 'string') return ''
  const preset = CANVAS_COLORS.find((item) => item.id === color)
  return preset ? `canvas-color-${preset.name}` : ''
}

function CanvasCard(props: {
  node: CanvasNode
  selected: boolean
  editing: boolean
  task: { title: string; status: keyof typeof STATUS_LABEL; priority: keyof typeof PRIORITY_LABEL } | null
  onText: (text: string) => void
  onDone: (then: 'child' | 'sibling' | null) => void
  onOpenLink: (target: string) => void
}) {
  const { node } = props
  const custom = typeof node.color === 'string' && node.color.startsWith('#') ? node.color : undefined
  const fileName = typeof node.file === 'string' ? node.file.split('/').pop()?.replace(/\.md$/i, '') ?? node.file : ''
  return (
    <div
      className={`canvas-node canvas-node-${['text', 'file', 'link', 'group'].includes(node.type) ? node.type : 'text'} ${colorClass(node.color)}`}
      data-testid="canvas-node"
      data-node-id={node.id}
      data-type={node.type}
      data-selected={props.selected ? 'true' : 'false'}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height, ...(custom ? { borderColor: custom } : {}) }}
    >
      {node.type === 'group' ? (
        props.editing ? (
          <CardEditor initial={node.label ?? ''} single onText={props.onText} onDone={props.onDone} />
        ) : (
          <span className="canvas-group-label">{node.label || 'Group'}</span>
        )
      ) : node.type === 'file' && !props.task && inlineAsset(node.file) ? (
        <CanvasMedia file={node.file!} />
      ) : node.type === 'file' ? (
        <div className="canvas-file">
          <span className="canvas-file-kind">{props.task ? '☑ Task' : fileKind(node.file)}</span>
          <span className="canvas-file-title">{props.task ? props.task.title : `${fileName}${node.subpath ?? ''}`}</span>
          {props.task ? (
            <span className="canvas-file-chips">
              <span className={`pill pill-status ${props.task.status === 'done' ? 'pill-ok' : props.task.status === 'review' ? 'pill-warn' : props.task.status === 'in_progress' ? 'pill-info' : 'pill-neutral'}`}>{STATUS_LABEL[props.task.status]}</span>
              <span className={`priority-chip priority-${props.task.priority}`}>{PRIORITY_LABEL[props.task.priority]}</span>
            </span>
          ) : (
            <span className="canvas-file-path">{node.file}</span>
          )}
        </div>
      ) : node.type === 'link' ? (
        <div className="canvas-file">
          <span className="canvas-file-kind">🔗 Link</span>
          <span className="canvas-file-title">{node.url}</span>
        </div>
      ) : props.editing ? (
        <CardEditor initial={node.text ?? ''} onText={props.onText} onDone={props.onDone} />
      ) : (node.text ?? '').trim().length > 0 ? (
        <div className="canvas-text"><MarkdownPreview text={node.text ?? ''} compact onOpenLink={props.onOpenLink} /></div>
      ) : (
        <div className="canvas-text canvas-text-empty">Empty card</div>
      )}
      {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
        <span key={side} className={`canvas-handle canvas-handle-${side}`} data-handle="connect" data-testid={`canvas-connect-${side}`} />
      ))}
      <span className="canvas-resize" data-handle="resize" data-testid="canvas-resize" />
    </div>
  )
}

/** The card's own text box: Enter finishes and adds a sibling, Tab a child, Shift-Enter is a new line. */
function CardEditor(props: { initial: string; single?: boolean; onText: (text: string) => void; onDone: (then: 'child' | 'sibling' | null) => void }) {
  const [text, setText] = useState(props.initial)
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const done = useRef(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    element.focus()
    element.setSelectionRange(element.value.length, element.value.length)
  }, [])
  const finish = (then: 'child' | 'sibling' | null): void => {
    if (done.current) return
    done.current = true
    props.onText(text)
    props.onDone(then)
  }
  return (
    <textarea
      ref={ref}
      className="canvas-node-editor"
      data-testid="canvas-node-editor"
      value={text}
      placeholder="Type…"
      onChange={(event) => setText(event.target.value)}
      onBlur={() => finish(null)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          finish(null)
        } else if (event.key === 'Tab' && !event.ctrlKey && !props.single) {
          event.preventDefault()
          finish('child')
        } else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          finish(props.single ? null : 'sibling')
        }
      }}
    />
  )
}

/** Notes and tasks by name: tasks from the workspace, notes from the index. */
function NotePicker(props: { tasks: ReadonlyArray<{ id: string; title: string; path: string }>; onPick: (path: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('')
  const [notes, setNotes] = useState<Array<{ path: string; title: string }>>([])
  useEffect(() => {
    let cancelled = false
    void window.flow?.vaultGraph().then((result) => {
      if (!cancelled) setNotes(result.nodes.map((node) => ({ path: node.path, title: node.title })))
    })
    return () => {
      cancelled = true
    }
  }, [])
  const taskPaths = new Set(props.tasks.map((task) => task.path))
  const needle = query.trim().toLowerCase()
  const items = [
    ...props.tasks.map((task) => ({ path: task.path, title: task.title, task: true })),
    ...notes.filter((note) => !taskPaths.has(note.path)).map((note) => ({ path: note.path, title: note.title, task: false })),
  ].filter((item) => needle.length === 0 || item.title.toLowerCase().includes(needle) || item.path.toLowerCase().includes(needle)).slice(0, 30)
  return (
    <div className="menu-popover canvas-picker" data-testid="canvas-picker" role="dialog" aria-label="Add a note or task">
      <input
        className="text-input"
        data-testid="canvas-picker-input"
        autoFocus
        placeholder="Find a note or task"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Escape') props.onClose()
          if (event.key === 'Enter' && items[0]) props.onPick(items[0].path)
        }}
      />
      <div className="canvas-picker-list">
        {items.map((item) => (
          <button key={item.path} type="button" className="menu-item" data-testid="canvas-picker-item" onClick={() => props.onPick(item.path)}>
            <span aria-hidden="true">{item.task ? '☑' : '📄'}</span> {item.title}
          </button>
        ))}
        {items.length === 0 ? <p className="muted">Nothing by that name</p> : null}
      </div>
    </div>
  )
}
