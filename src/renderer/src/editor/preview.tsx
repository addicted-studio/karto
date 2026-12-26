import { Fragment, type ReactNode } from 'react'
import { displayInlines, inlineText, parseInlines, parseMarkdownView, type MarkdownBlock, type MarkdownInline } from '../../../domain/markdown-view'
import { calloutLabel, calloutTone } from '../../../shared/callouts'
import { bareLinkLine } from '../../../domain/link-preview'
import { LinkCard } from './LinkCard'
import { BaseBlock, EmbedView, MathView, MediaView, MermaidView, openAddress, plainAddress } from './rich'

/** The address when a paragraph is one bare link and nothing else. */
function soleLink(inlines: readonly MarkdownInline[]): string | null {
  if (inlines.length !== 1) return null
  const only = inlines[0]!
  if (only.type === 'text') return bareLinkLine(only.value)
  if (only.type === 'link' && only.label === only.href) return bareLinkLine(only.href)
  return null
}

interface Shown {
  notePath: string
  depth: number
  open?: (target: string) => void
  onToggleLine?: (line: number) => void
  /** Footnotes met so far, in order: a name, or the text of one written in place. */
  notes: Array<{ id: string; inlines: readonly MarkdownInline[] }>
  written: ReadonlyMap<string, readonly MarkdownInline[]>
}

export function MarkdownPreview(props: { text: string; onToggleLine?: (line: number) => void; onOpenLink?: (target: string) => void; compact?: boolean; notePath?: string; depth?: number }) {
  const view = parseMarkdownView(props.text)
  const shown: Shown = {
    notePath: props.notePath ?? '',
    depth: props.depth ?? 0,
    open: props.onOpenLink,
    onToggleLine: props.onToggleLine,
    notes: [],
    written: new Map(view.footnotes.map((note) => [note.id, note.inlines])),
  }
  const blocks = renderBlocks(view.blocks, shown)
  return (
    <article className={props.compact ? 'note-page note-page-compact' : 'note-page'} data-testid={props.compact ? 'note-embed-text' : 'note-text'}>
      {view.properties !== null ? (
        <details className="note-properties-block">
          <summary>Properties</summary>
          <pre>{view.properties}</pre>
        </details>
      ) : null}
      {blocks}
      {shown.notes.length > 0 ? (
        <ol className="note-footnotes">
          {shown.notes.slice().map((note, index) => <li key={index}>{renderInlines(note.inlines, shown)}</li>)}
        </ol>
      ) : null}
      {view.blocks.length === 0 && view.properties === null ? <p className="muted">This note is empty</p> : null}
    </article>
  )
}

function renderBlocks(blocks: readonly MarkdownBlock[], shown: Shown): ReactNode[] {
  return blocks.map((block, index) => {
    if (block.type === 'heading') {
      const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      return <Tag key={index}>{renderInlines(block.inlines, shown)}</Tag>
    }
    if (block.type === 'paragraph') {
      const alone = soleLink(block.inlines)
      if (alone) return <div key={index} className="note-link-card"><LinkCard url={alone} /></div>
      // A note or a base inside the line is a block of its own, which a paragraph cannot hold.
      const Tag = block.inlines.some((inline) => inline.type === 'embed') ? 'div' : 'p'
      return <Tag key={index} className={Tag === 'div' ? 'note-paragraph' : undefined}>{renderInlines(displayInlines(block.inlines), shown)}</Tag>
    }
    if (block.type === 'math') return <MathView key={index} tex={block.text} display />
    if (block.type === 'code') {
      const language = block.language.toLowerCase()
      if (language === 'mermaid') return <MermaidView key={index} text={block.text} />
      if (language === 'base' && shown.depth < 4) return <BaseBlock key={index} source={block.text} notePath={shown.notePath} onOpenLink={shown.open} />
      return (
        <pre key={index} className="note-code">
          {block.language ? <span className="note-code-lang">{block.language}</span> : null}
          <code>{block.text}</code>
        </pre>
      )
    }
    if (block.type === 'rule') return <hr key={index} />
    if (block.type === 'quote') return <blockquote key={index}>{renderBlocks(block.blocks, shown)}</blockquote>
    if (block.type === 'callout') {
      const title = <span className="note-callout-title">{block.title ? renderInlines(parseInlines(block.title), shown) : calloutLabel(block.kind)}</span>
      const className = `note-callout note-callout-${calloutTone(block.kind)}`
      const body = renderBlocks(block.blocks, shown)
      if (block.fold === null) return <aside key={index} className={className} data-callout={block.kind}>{title}{body}</aside>
      return <details key={index} className={className} data-callout={block.kind} open={block.fold === '+'}><summary>{title}</summary>{body}</details>
    }
    if (block.type === 'table') {
      return (
        <div key={index} className="note-table-wrap">
          <table>
            <thead>
              <tr>{block.header.map((cell, cellIndex) => <th key={cellIndex}>{renderInlines(parseInlines(cell), shown)}</th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{renderInlines(parseInlines(cell), shown)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    }
    const ListTag = block.ordered ? 'ol' : 'ul'
    return (
      <ListTag key={index} start={block.ordered && block.start !== 1 ? block.start : undefined} className={block.items.some((item) => item.checked !== null) ? 'note-checks' : undefined}>
        {block.items.map((item) => (
          <li key={item.line}>
            {item.checked !== null ? (
              <label className="note-check-row">
                <input type="checkbox" checked={item.checked} onChange={() => shown.onToggleLine?.(item.line)} />
                <span>{renderInlines(displayInlines(item.inlines), shown)}</span>
              </label>
            ) : renderInlines(displayInlines(item.inlines), shown)}
            {renderBlocks(item.blocks, shown)}
          </li>
        ))}
      </ListTag>
    )
  })
}

function renderInlines(inlines: readonly MarkdownInline[], shown: Shown): ReactNode[] {
  return inlines.map((inline, index) => {
    if (inline.type === 'text') return <Fragment key={index}>{inline.value}</Fragment>
    if (inline.type === 'break') return <br key={index} />
    if (inline.type === 'strong') return <strong key={index}>{renderInlines(inline.children, shown)}</strong>
    if (inline.type === 'em') return <em key={index}>{renderInlines(inline.children, shown)}</em>
    if (inline.type === 'strike') return <del key={index}>{renderInlines(inline.children, shown)}</del>
    if (inline.type === 'mark') return <mark key={index} className="note-mark">{renderInlines(inline.children, shown)}</mark>
    if (inline.type === 'code') return <code key={index}>{inline.value}</code>
    if (inline.type === 'math') return <MathView key={index} tex={inline.value} display={inline.display} />
    if (inline.type === 'footnote') {
      const written = inline.text !== null ? parseInlines(inline.text) : shown.written.get(inline.id)
      if (!written) return <Fragment key={index}>{`[^${inline.id}]`}</Fragment>
      let at = inline.text === null ? shown.notes.findIndex((note) => note.id === inline.id) : -1
      if (at < 0) at = shown.notes.push({ id: inline.id, inlines: written }) - 1
      return <sup key={index} className="note-footnote" title={inlineText(written)}>{at + 1}</sup>
    }
    if (inline.type === 'link') {
      return (
        <a key={index} href={inline.href} title={inline.href} onClick={(event) => {
          event.preventDefault()
          openAddress(inline.href, shown.open)
        }}>
          {inline.label}
        </a>
      )
    }
    if (inline.type === 'wiki') return <WikiLink key={index} target={inline.target} label={inline.label} onOpen={shown.open} />
    if (inline.type === 'image') {
      // `![A caption|300](address)`: the size stands with the caption.
      const size = /(?:^|\|)\s*(\d+(?:x\d+)?)\s*$/.exec(inline.alt)?.[1]
      const address = /^https?:/i.test(inline.src) ? inline.src : plainAddress(inline.src)
      return <MediaView key={index} raw={size ? `${address}|${size}` : address} alt={size ? '' : inline.alt} notePath={shown.notePath} onOpenLink={shown.open} />
    }
    return <EmbedView key={index} raw={inline.target} notePath={shown.notePath} depth={shown.depth} onOpenLink={shown.open} />
  })
}

function WikiLink(props: { target: string; label: string; onOpen?: (target: string) => void }) {
  return (
    <span
      className="note-wiki"
      data-target={props.target}
      title={props.target}
      role={props.onOpen ? 'link' : undefined}
      onMouseDown={(event) => {
        if (!props.onOpen || event.button !== 0) return
        event.preventDefault()
        props.onOpen(props.target)
      }}
    >
      {props.label}
    </span>
  )
}
