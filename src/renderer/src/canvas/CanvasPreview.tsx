/**
 * A canvas shown, not edited: inside a note where `![[Map.canvas]]` stands, scaled to fit the block.
 * A click opens the canvas itself. The picture is redrawn when the file changes.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { bounds, CANVAS_COLORS, edgePath, parseCanvas, type CanvasDoc, type CanvasNode } from '../../../domain/canvas'
import { MarkdownPreview } from '../editor/preview'
import { CanvasMedia, fileKind, inlineAsset } from './CanvasMedia'

const MAX_HEIGHT = 420
const PAD = 24

export function CanvasPreview(props: { relativePath: string; onOpen?: () => void }) {
  const [doc, setDoc] = useState<CanvasDoc | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [width, setWidth] = useState(0)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = (): void => {
      void window.flow?.readCanvas(props.relativePath).then((result) => {
        if (cancelled) return
        if (!result.ok || result.text === null) {
          setProblem(result.message ?? 'This canvas could not be read')
          return
        }
        const parsed = parseCanvas(result.text)
        if (!parsed.ok) {
          setProblem(parsed.message)
          return
        }
        setProblem(null)
        setDoc(parsed.doc)
      })
    }
    load()
    const stop = window.flow?.onVaultChanged?.(() => load())
    return () => {
      cancelled = true
      stop?.()
    }
  }, [props.relativePath])

  useEffect(() => {
    const element = boxRef.current
    if (!element) return
    const measure = (): void => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const box = useMemo(() => (doc ? bounds(doc) : null), [doc])
  const nodesById = useMemo(() => new Map((doc?.nodes ?? []).map((node) => [node.id, node])), [doc])
  const scale = box && width > 0 ? Math.min(1, (width - PAD * 2) / Math.max(1, box.width), (MAX_HEIGHT - PAD * 2) / Math.max(1, box.height)) : 1
  const height = box ? Math.round(box.height * scale + PAD * 2) : 120
  const name = props.relativePath.split('/').pop()?.replace(/\.canvas$/i, '') ?? props.relativePath

  return (
    <div
      ref={boxRef}
      className="canvas-preview"
      data-testid="canvas-preview"
      data-path={props.relativePath}
      data-nodes={doc?.nodes.length ?? 0}
      role={props.onOpen ? 'button' : undefined}
      tabIndex={props.onOpen ? 0 : undefined}
      title={props.onOpen ? `Open ${name}` : undefined}
      style={{ height }}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (props.onOpen && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault()
          props.onOpen()
        }
      }}
    >
      <span className="canvas-preview-name">🧠 {name}</span>
      {problem ? <p className="canvas-preview-note">{problem}</p> : null}
      {doc && !box && !problem ? <p className="canvas-preview-note">This canvas is empty</p> : null}
      {doc && box ? (
        <div className="canvas-world" style={{ transform: `translate(${(width - box.width * scale) / 2 - box.x * scale}px, ${PAD - box.y * scale}px) scale(${scale})` }}>
          <svg className="canvas-edges" width="1" height="1" aria-hidden="true">
            <defs>
              <marker id="canvas-preview-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="context-stroke" />
              </marker>
            </defs>
            {doc.edges.map((edge) => {
              const from = nodesById.get(edge.fromNode)
              const to = nodesById.get(edge.toNode)
              if (!from || !to) return null
              const path = edgePath(from, to, edge.fromSide, edge.toSide)
              return (
                <g key={edge.id} className={`canvas-edge ${colorClass(edge.color)}`}>
                  <path className="canvas-edge-line" d={path.d} markerEnd={edge.toEnd === 'none' ? undefined : 'url(#canvas-preview-arrow)'} markerStart={edge.fromEnd === 'arrow' ? 'url(#canvas-preview-arrow)' : undefined} />
                  {edge.label ? <text className="canvas-edge-label" x={path.middle.x} y={path.middle.y - 6} textAnchor="middle">{edge.label}</text> : null}
                </g>
              )
            })}
          </svg>
          {doc.nodes.map((node) => <PreviewCard key={node.id} node={node} />)}
        </div>
      ) : null}
    </div>
  )
}

function PreviewCard(props: { node: CanvasNode }) {
  const { node } = props
  const kind = ['text', 'file', 'link', 'group'].includes(node.type) ? node.type : 'text'
  const custom = typeof node.color === 'string' && node.color.startsWith('#') ? node.color : undefined
  const fileName = typeof node.file === 'string' ? node.file.split('/').pop()?.replace(/\.md$/i, '') ?? node.file : ''
  return (
    <div className={`canvas-node canvas-node-${kind} ${colorClass(node.color)}`} data-testid="canvas-preview-node" style={{ left: node.x, top: node.y, width: node.width, height: node.height, ...(custom ? { borderColor: custom } : {}) }}>
      {kind === 'group' ? (
        <span className="canvas-group-label">{node.label || 'Group'}</span>
      ) : kind === 'file' ? (
        inlineAsset(node.file) ? <CanvasMedia file={node.file!} /> : <div className="canvas-file">
          <span className="canvas-file-kind">{fileKind(node.file)}</span>
          <span className="canvas-file-title">{fileName}{node.subpath ?? ''}</span>
        </div>
      ) : kind === 'link' ? (
        <div className="canvas-file">
          <span className="canvas-file-kind">🔗 Link</span>
          <span className="canvas-file-title">{node.url}</span>
        </div>
      ) : (
        <div className="canvas-text"><MarkdownPreview text={node.text ?? ''} compact /></div>
      )}
    </div>
  )
}

function colorClass(color: unknown): string {
  if (typeof color !== 'string') return ''
  const preset = CANVAS_COLORS.find((item) => item.id === color)
  return preset ? `canvas-color-${preset.name}` : ''
}
