import { splitCells } from './table'

export type MarkdownInline =
  | { type: 'text'; value: string }
  /** Marked text. `value` is the source between the marks, `children` what stands there. */
  | { type: 'strong'; value: string; children: MarkdownInline[] }
  | { type: 'em'; value: string; children: MarkdownInline[] }
  | { type: 'strike'; value: string; children: MarkdownInline[] }
  /** `==text==`: a phrase marked with the highlighter. */
  | { type: 'mark'; value: string; children: MarkdownInline[] }
  | { type: 'code'; value: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'wiki'; label: string; target: string }
  | { type: 'image'; alt: string; src: string }
  | { type: 'embed'; target: string }
  /** `$x^2$`, or `$$…$$` inside a line. */
  | { type: 'math'; value: string; display: boolean }
  /** `[^name]`, or `^[a note written in place]`, which has its text with it. */
  | { type: 'footnote'; id: string; text: string | null }
  /** A line ended inside a paragraph. */
  | { type: 'break' }

export interface MarkdownListItem {
  checked: boolean | null
  line: number
  inlines: MarkdownInline[]
  /** What is indented under the item: more lists, paragraphs, code. */
  blocks: MarkdownBlock[]
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; inlines: MarkdownInline[]; line: number }
  | { type: 'paragraph'; inlines: MarkdownInline[]; line: number }
  | { type: 'list'; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: 'code'; language: string; text: string }
  | { type: 'math'; text: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  /** `fold` is the sign after the kind: `-` starts closed, `+` open, null cannot be folded. */
  | { type: 'callout'; kind: string; title: string; fold: '-' | '+' | null; blocks: MarkdownBlock[] }
  | { type: 'quote'; blocks: MarkdownBlock[] }
  | { type: 'rule' }

export interface MarkdownView {
  properties: string | null
  blocks: MarkdownBlock[]
  /** Footnotes by name, in the order they are written. */
  footnotes: Array<{ id: string; inlines: MarkdownInline[] }>
}

interface SourceLine {
  text: string
  line: number
}

const INLINE = new RegExp([
  /\\([!-/:-@[-`{-~])/, // 1 escaped sign
  /(`+)(?!`)(.+?)(?<!`)\2(?!`)/, // 2, 3 code
  /!\[\[([^\]\n]+)\]\]/, // 4 embed
  /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/, // 5, 6 wiki link
  /!\[([^\]\n]*)\]\((<[^>\n]+>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+"[^"\n]*")?\)/, // 7, 8 picture
  /\[\^([^\]\s]+)\]/, // 9 footnote
  /\^\[([^\]\n]+)\]/, // 10 footnote in place
  /\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((<[^>\n]+>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+"[^"\n]*")?\)/, // 11, 12 link
  /\$\$([^\n]+?)\$\$/, // 13 math on its own
  /\$(?![\s$])((?:\\.|[^$\n\\])+?)(?<!\s)\$(?!\d)/, // 14 math in the line
  /<?(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"*_~])>?/, // 15 address
  /(?<!=)==(?=[^\s=])([^\n]*?[^\s=])==(?!=)/, // 16 highlight
  /~~(?=\S)([^\n]*?\S)~~/, // 17 struck
  /\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)/, // 18 strong
  /(?<![\p{L}\p{N}_])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/u, // 19 strong
  /(?<![\p{L}\p{N}*])\*(?=[^\s*])((?:\*\*[^\n]*?\*\*|[^*\n])*?[^\s])\*(?![\p{L}\p{N}*])/u, // 20 em
  /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/u, // 21 em
  /\n|<br\s*\/?>/, // a line ended
].map((part) => part.source).join('|'), 'gu')

const FOOTNOTE = /^\[\^([^\]\s]+)\]:[ \t]*(.*)$/

/** Comments, `%%…%%` and `<!--…-->`, taken out wherever they are but in code; the count of lines stays. */
export function withoutComments(text: string): string {
  if (!text.includes('%%') && !text.includes('<!--')) return text
  return text.replace(/(^|\n)([ \t>]*)(```+|~~~+)[\s\S]*?(?:\n[ \t>]*\3[^\n]*|$(?![\s\S]))|(`+)(?!`)[^\n]*?(?<!`)\4(?!`)|%%[\s\S]*?(?:%%|$(?![\s\S]))|<!--[\s\S]*?-->/g, (whole) => (
    whole.startsWith('%%') || whole.startsWith('<!--') ? whole.replace(/[^\n]/g, '') : whole
  ))
}

export function parseMarkdownView(text: string): MarkdownView {
  const all = text.split(/\r?\n/)
  let start = 0
  let properties: string | null = null
  if ((all[0] ?? '').trim() === '---') {
    const end = all.findIndex((line, index) => index > 0 && line.trim() === '---')
    if (end > 0) {
      properties = all.slice(1, end).join('\n')
      start = end + 1
    }
  }
  const footnotes: MarkdownView['footnotes'] = []
  const lines = withoutComments(all.slice(start).join('\n')).split('\n').map((line, index) => ({ text: line, line: start + index }))
  return { properties, blocks: parseBlocks(lines, footnotes), footnotes }
}

function parseBlocks(lines: readonly SourceLine[], footnotes: MarkdownView['footnotes']): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const at = (index: number): string => lines[index]?.text ?? ''
  let index = 0
  while (index < lines.length) {
    const line = at(index)
    if (line.trim().length === 0) {
      index += 1
      continue
    }
    const fence = /^\s{0,3}(```+|~~~+)(.*)$/.exec(line)
    if (fence) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !at(index).trim().startsWith(fence[1]!)) {
        body.push(at(index))
        index += 1
      }
      index += 1
      blocks.push({ type: 'code', language: (fence[2] ?? '').trim(), text: body.join('\n') })
      continue
    }
    if (line.trim().startsWith('$$')) {
      const body = [line.trim().slice(2)]
      if (body[0]!.includes('$$')) {
        if (body[0]!.trim().endsWith('$$') && body[0]!.trim().length > 2) {
          blocks.push({ type: 'math', text: body[0]!.trim().slice(0, -2).trim() })
          index += 1
          continue
        }
      } else if (lines.slice(index + 1).some((next) => next.text.includes('$$'))) {
        index += 1
        while (!at(index).includes('$$')) {
          body.push(at(index))
          index += 1
        }
        body.push(at(index).slice(0, at(index).indexOf('$$')))
        index += 1
        blocks.push({ type: 'math', text: body.join('\n').trim() })
        continue
      }
    }
    const footnote = FOOTNOTE.exec(line)
    if (footnote) {
      const body = [footnote[2] ?? '']
      index += 1
      while (index < lines.length && /^(?:\t| {2,})\S/.test(at(index))) {
        body.push(at(index).trim())
        index += 1
      }
      footnotes.push({ id: footnote[1]!, inlines: parseInlines(body.join(' ')) })
      continue
    }
    const heading = /^(#{1,6})[ \t]+(.*)$/.exec(line)
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6,
        inlines: parseInlines(stripNoise(heading[2] ?? '')),
        line: lines[index]!.line,
      })
      index += 1
      continue
    }
    if (/^([-*_])(?:\s*\1){2,}\s*$/.test(line.trim())) {
      blocks.push({ type: 'rule' })
      index += 1
      continue
    }
    if (isTableStart(line, at(index + 1))) {
      const header = splitRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && at(index).trim().length > 0 && at(index).includes('|')) {
        rows.push(splitRow(at(index)))
        index += 1
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }
    if (line.startsWith('>')) {
      const collected: SourceLine[] = []
      while (index < lines.length && at(index).startsWith('>')) {
        collected.push({ text: at(index).replace(/^>\s?/, ''), line: lines[index]!.line })
        index += 1
      }
      const callout = /^\s*\[!([^\]|]+)(?:\|[^\]]*)?\]([+-]?)[ \t]*(.*)$/.exec(collected[0]?.text ?? '')
      if (callout) {
        blocks.push({
          type: 'callout',
          kind: callout[1]!.trim().toLowerCase(),
          title: callout[3] ?? '',
          fold: callout[2] === '-' || callout[2] === '+' ? callout[2] : null,
          blocks: parseBlocks(collected.slice(1), footnotes),
        })
      } else {
        blocks.push({ type: 'quote', blocks: parseBlocks(collected, footnotes) })
      }
      continue
    }
    if (isListLine(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const base = indentOf(line)
      const items: MarkdownListItem[] = []
      while (index < lines.length && isListLine(at(index)) && /^\s*\d+[.)]\s+/.test(at(index)) === ordered && indentOf(at(index)) < base + 2) {
        const rest = at(index).replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        const check = /^\[(.)\]\s+(.*)$/.exec(rest) ?? /^\[([ xX])\]\s*(.*)$/.exec(rest)
        const lineNumber = lines[index]!.line
        const own = [check ? check[2] ?? '' : rest]
        const inner: SourceLine[] = []
        index += 1
        while (index < lines.length) {
          const next = at(index)
          if (next.trim().length === 0) {
            const after = lines.slice(index).find((item) => item.text.trim().length > 0)
            if (!after || indentOf(after.text) < base + 2) break
            inner.push({ text: '', line: lines[index]!.line })
          } else if (indentOf(next) >= base + 2) {
            // Text carried on under the item's own line belongs to that line.
            if (inner.length === 0 && !startsBlock(next.trim())) own.push(next.trim())
            else inner.push({ text: next, line: lines[index]!.line })
          } else break
          index += 1
        }
        const margin = Math.min(...inner.filter((item) => item.text.trim().length > 0).map((item) => indentOf(item.text)))
        items.push({
          checked: check ? check[1] !== ' ' : null,
          line: lineNumber,
          inlines: parseInlines(own.map(stripNoise).join('\n')),
          blocks: parseBlocks(inner.map((item) => ({ text: outdent(item.text, margin), line: item.line })), footnotes),
        })
      }
      blocks.push({ type: 'list', ordered, start: ordered ? Number(/\d+/.exec(line)![0]) : 1, items })
      continue
    }
    const paragraph: string[] = []
    const lineNumber = lines[index]!.line
    do {
      paragraph.push(at(index))
      index += 1
    } while (index < lines.length && at(index).trim().length > 0 && !startsBlock(at(index)))
    const value = paragraph.map(stripNoise).filter((item) => item.length > 0).join('\n')
    if (value.length > 0) blocks.push({ type: 'paragraph', inlines: parseInlines(value), line: lineNumber })
  }
  return blocks
}

/** How far a line is moved in, a tab counting as four. */
function indentOf(line: string): number {
  let width = 0
  for (const char of line) {
    if (char === '\t') width += 4 - (width % 4)
    else if (char === ' ') width += 1
    else break
  }
  return width
}

function outdent(line: string, width: number): string {
  const indent = indentOf(line)
  return `${' '.repeat(Math.max(0, indent - width))}${line.trimStart()}`
}

export function toggleCheckbox(text: string, lineIndex: number): string | null {
  const separator = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const line = lines[lineIndex]
  if (line === undefined) return null
  let next = line
  if (line.includes('[ ]')) next = line.replace('[ ]', '[x]')
  else if (/\[(?:x|X)\]/.test(line)) next = line.replace(/\[(?:x|X)\]/, '[ ]')
  else return null
  if (next === line) return null
  lines[lineIndex] = next
  return lines.join(separator)
}

export function displayInlines(inlines: readonly MarkdownInline[]): MarkdownInline[] {
  const shown: MarkdownInline[] = []
  for (let index = 0; index < inlines.length; index += 1) {
    const inline = inlines[index]
    if (!inline) continue
    const next = inlines[index + 1]
    shown.push(inline)
    if (
      inline.type === 'embed'
      && isImageEmbed(inline.target)
      && next?.type === 'text'
      && isOnlySentencePeriod(next.value)
    ) {
      index += 1
    }
  }
  return shown
}

function isImageEmbed(target: string): boolean {
  const path = (target.split('|')[0] ?? target).split('#')[0]?.trim().toLowerCase() ?? ''
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/.test(path)
}

function isOnlySentencePeriod(value: string): boolean {
  return /^[ \t]*\.[ \t]*$/.test(value)
}

export function inlineText(inlines: readonly MarkdownInline[]): string {
  return inlines.map((inline): string => {
    if (inline.type === 'text' || inline.type === 'code' || inline.type === 'math') return inline.value
    if (inline.type === 'strong' || inline.type === 'em' || inline.type === 'mark' || inline.type === 'strike') return inlineText(inline.children)
    if (inline.type === 'link' || inline.type === 'wiki') return inline.label
    if (inline.type === 'image') return inline.alt
    if (inline.type === 'footnote') return ''
    if (inline.type === 'break') return ' '
    return inline.target
  }).join('')
}

export function parseInlines(value: string): MarkdownInline[] {
  const source = withoutComments(value)
  const inlines: MarkdownInline[] = []
  const text = (added: string): void => {
    const last = inlines[inlines.length - 1]
    if (last?.type === 'text') last.value += added
    else inlines.push({ type: 'text', value: added })
  }
  let cursor = 0
  for (const match of source.matchAll(INLINE)) {
    if (match.index > cursor) text(source.slice(cursor, match.index))
    if (match[1] !== undefined) text(match[1])
    else inlines.push(inlineFrom(match))
    cursor = match.index + match[0].length
  }
  if (cursor < source.length) text(source.slice(cursor))
  if (inlines.length === 0) inlines.push({ type: 'text', value: '' })
  return inlines
}

function inlineFrom(match: RegExpMatchArray): MarkdownInline {
  if (match[3] !== undefined) return { type: 'code', value: match[3].replace(/^ (.*[^ ].*) $/, '$1') }
  if (match[4] !== undefined) return { type: 'embed', target: match[4] }
  if (match[5] !== undefined) return { type: 'wiki', target: match[5].replace(/\\$/, ''), label: match[6] ?? match[5] }
  if (match[8] !== undefined) return { type: 'image', alt: match[7] ?? '', src: bareAddress(match[8]) }
  if (match[9] !== undefined) return { type: 'footnote', id: match[9], text: null }
  if (match[10] !== undefined) return { type: 'footnote', id: '', text: match[10] }
  if (match[12] !== undefined) return { type: 'link', label: inlineText(parseInlines(match[11] ?? '')), href: bareAddress(match[12]) }
  if (match[13] !== undefined) return { type: 'math', value: match[13].trim(), display: true }
  if (match[14] !== undefined) return { type: 'math', value: match[14], display: false }
  if (match[15] !== undefined) return { type: 'link', label: match[15], href: match[15] }
  const marked = (type: 'mark' | 'strike' | 'strong' | 'em', value: string): MarkdownInline => ({ type, value, children: parseInlines(value) })
  if (match[16] !== undefined) return marked('mark', match[16])
  if (match[17] !== undefined) return marked('strike', match[17])
  if (match[18] !== undefined || match[19] !== undefined) return marked('strong', match[18] ?? match[19] ?? '')
  if (match[20] !== undefined || match[21] !== undefined) return marked('em', match[20] ?? match[21] ?? '')
  return { type: 'break' }
}

function bareAddress(address: string): string {
  return address.replace(/^<|>$/g, '')
}

/** A block's own id at the end of a line is a name for links, not text. */
function stripNoise(value: string): string {
  return value.replace(/(?:^|\s+)\^[A-Za-z0-9-]+\s*$/g, '').trim()
}

function isListLine(line: string): boolean {
  return /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(line)
}

function isTableStart(header: string, divider: string): boolean {
  return header.includes('|') && divider.includes('|') && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(divider)
}

function splitRow(line: string): string[] {
  return splitCells(line).map((cell) => line.slice(cell.from, cell.to).trim().replace(/\\\|/g, '|'))
}

function startsBlock(line: string): boolean {
  return (
    /^\s{0,3}(?:```|~~~)/.test(line)
    || line.startsWith('>')
    || line.startsWith('$$')
    || /^(#{1,6})[ \t]+/.test(line)
    || FOOTNOTE.test(line)
    || isListLine(line)
    || /^\s*\|.*\|\s*$/.test(line)
    || /^([-*_])(?:\s*\1){2,}\s*$/.test(line.trim())
  )
}
