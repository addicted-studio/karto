/**
 * The language of Obsidian Bases, in filters, formulas and summaries: `price * 2`, `file.mtime > now() - "1 week"`,
 * `if(done, "✓", due.relative())`, `file.hasLink(this.file)`, `tags.filter(value.startsWith("a"))`. The functions
 * follow https://obsidian.md/help/bases/functions. A text is parsed once and kept; what cannot be parsed or run
 * throws an ExprError whose message is fit to show. Pure and browser-safe.
 */

export class ExprError extends Error {}

/** A date, or a date and a time, in the local time zone. */
export class DateValue {
  constructor(readonly date: Date, readonly hasTime: boolean) {}
  toString(): string {
    return formatMoment(this.date, this.hasTime ? 'YYYY-MM-DD HH:mm' : 'YYYY-MM-DD')
  }
}

export class DurationValue {
  constructor(readonly months: number, readonly ms: number) {}
  toString(): string {
    return durationText(this)
  }
}

/** A link to a note, a file or a web address. */
export class LinkValue {
  constructor(readonly target: string, readonly display: string | null, readonly external: boolean) {}
  toString(): string {
    if (this.display) return this.display
    return this.external ? this.target : this.target.split('#')[0]!.replace(/\.md$/i, '').split('/').pop() || this.target
  }
}

export class ImageValue {
  constructor(readonly target: string) {}
  toString(): string {
    return this.target
  }
}

export class IconValue {
  constructor(readonly name: string) {}
  toString(): string {
    return ''
  }
}

/** What the language needs to know of a file. */
export interface ExprFile {
  path: string
  name: string
  folder: string
  ext: string
  tags: string[]
  properties: Record<string, unknown>
  size?: number
  ctime?: number
  mtime?: number
  /** Targets as written, lowercased, without heading or label. */
  links?: string[]
  embeds?: string[]
}

export class FileValue {
  constructor(readonly file: ExprFile) {}
  toString(): string {
    return this.file.name
  }
}

export interface ExprScope {
  /** The row; null inside a summary. */
  file: ExprFile | null
  /** The base's own file, or the note it is embedded in. */
  self: ExprFile | null
  now: Date
  formula: (name: string) => unknown
  /** The file a link or a path names, seen from another file. */
  find: (target: string, from: ExprFile | null) => ExprFile | null
  backlinks: (file: ExprFile) => ExprFile[]
  locals?: Record<string, unknown>
}

type Node =
  | { kind: 'value'; value: unknown }
  | { kind: 'list'; items: Node[] }
  | { kind: 'object'; entries: Array<[string, Node]> }
  | { kind: 'name'; name: string }
  | { kind: 'dashed'; name: string; parts: Node }
  | { kind: 'member'; object: Node; name: string }
  | { kind: 'index'; object: Node; index: Node }
  | { kind: 'call'; callee: Node; args: Node[] }
  | { kind: 'not'; item: Node }
  | { kind: 'minus'; item: Node }
  | { kind: 'binary'; op: string; left: Node; right: Node }

/* ---------- reading ---------- */

type Token = { type: 'value' | 'name' | 'op' | 'end'; text: string; value?: unknown }

const parsed = new Map<string, Node | ExprError>()

export function parseExpr(text: string): Node {
  const known = parsed.get(text)
  if (known instanceof ExprError) throw known
  if (known) return known
  try {
    const node = new Reader(tokenize(text)).whole()
    parsed.set(text, node)
    return node
  } catch (error) {
    const failure = error instanceof ExprError ? error : new ExprError(`Karto cannot read ${text}`)
    parsed.set(text, failure)
    throw failure
  }
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  let at = 0
  while (at < text.length) {
    const char = text[at]!
    if (/\s/.test(char)) {
      at += 1
      continue
    }
    if (char === '"' || char === "'") {
      let value = ''
      let end = at + 1
      while (end < text.length && text[end] !== char) {
        if (text[end] === '\\' && end + 1 < text.length) {
          const next = text[end + 1]!
          value += next === 'n' ? '\n' : next === 't' ? '\t' : next === '"' || next === "'" || next === '\\' ? next : `\\${next}`
          end += 2
        } else {
          value += text[end]
          end += 1
        }
      }
      if (end >= text.length) throw new ExprError(`A quote is not closed in ${text}`)
      tokens.push({ type: 'value', text: value, value })
      at = end + 1
      continue
    }
    const last = tokens[tokens.length - 1]
    const afterValue = last !== undefined && (last.type === 'value' || (last.type === 'name' && !/^(and|or|not)$/i.test(last.text)) || last.text === ')' || last.text === ']')
    if (char === '/' && !afterValue) {
      const found = /^\/((?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+)\/([a-z]*)/.exec(text.slice(at))
      if (!found) throw new ExprError(`A pattern is not closed in ${text}`)
      try {
        tokens.push({ type: 'value', text: found[0], value: new RegExp(found[1]!, found[2]) })
      } catch {
        throw new ExprError(`${found[0]} is not a pattern Karto can read`)
      }
      at += found[0].length
      continue
    }
    const number = /^\d+(?:\.\d+)?/.exec(text.slice(at))
    if (number) {
      tokens.push({ type: 'value', text: number[0], value: Number(number[0]) })
      at += number[0].length
      continue
    }
    const name = /^[\p{L}_$][\p{L}\p{M}\p{N}_$]*(?:-[\p{L}_$][\p{L}\p{M}\p{N}_$]*)*/u.exec(text.slice(at))
    if (name) {
      tokens.push({ type: 'name', text: name[0] })
      at += name[0].length
      continue
    }
    const op = /^(?:===|!==|==|!=|<=|>=|&&|\|\||[<>!+\-*/%().,[\]{}:])/.exec(text.slice(at))
    if (!op) throw new ExprError(`Karto cannot read “${char}” in ${text}`)
    tokens.push({ type: 'op', text: op[0].slice(0, op[0].length === 3 ? 2 : undefined) })
    at += op[0].length
  }
  tokens.push({ type: 'end', text: '' })
  return tokens
}

const COMPARE = new Set(['==', '!=', '<', '<=', '>', '>='])

class Reader {
  private at = 0
  constructor(private readonly tokens: Token[]) {}

  whole(): Node {
    const node = this.or()
    if (this.peek().type !== 'end') throw new ExprError(`Karto did not expect “${this.peek().text}”`)
    return node
  }
  private peek(): Token {
    return this.tokens[this.at]!
  }
  private take(op: string): boolean {
    const token = this.peek()
    if (token.type !== 'op' || token.text !== op) return false
    this.at += 1
    return true
  }
  private word(word: string): boolean {
    const token = this.peek()
    if (token.type !== 'name' || token.text.toLowerCase() !== word) return false
    this.at += 1
    return true
  }
  private need(op: string): void {
    if (!this.take(op)) throw new ExprError(`“${op}” is missing`)
  }
  private or(): Node {
    let left = this.and()
    while (this.take('||') || this.word('or')) left = { kind: 'binary', op: '||', left, right: this.and() }
    return left
  }
  private and(): Node {
    let left = this.not()
    while (this.take('&&') || this.word('and')) left = { kind: 'binary', op: '&&', left, right: this.not() }
    return left
  }
  /** The word `not` covers a whole comparison; the sign `!` only what it stands before. */
  private not(): Node {
    return this.word('not') ? { kind: 'not', item: this.not() } : this.compare()
  }
  private compare(): Node {
    let left = this.sum()
    while (this.peek().type === 'op' && COMPARE.has(this.peek().text)) {
      const op = this.peek().text
      this.at += 1
      left = { kind: 'binary', op, left, right: this.sum() }
    }
    return left
  }
  private sum(): Node {
    let left = this.product()
    for (;;) {
      const op = this.take('+') ? '+' : this.take('-') ? '-' : null
      if (!op) return left
      left = { kind: 'binary', op, left, right: this.product() }
    }
  }
  private product(): Node {
    let left = this.unary()
    for (;;) {
      const op = this.take('*') ? '*' : this.take('/') ? '/' : this.take('%') ? '%' : null
      if (!op) return left
      left = { kind: 'binary', op, left, right: this.unary() }
    }
  }
  private unary(): Node {
    if (this.take('!')) return { kind: 'not', item: this.unary() }
    if (this.take('-')) return { kind: 'minus', item: this.unary() }
    return this.postfix()
  }
  private postfix(): Node {
    let node = this.primary()
    for (;;) {
      if (this.take('.')) {
        const token = this.peek()
        if (token.type !== 'name') throw new ExprError('A name is missing after a dot')
        this.at += 1
        node = { kind: 'member', object: node, name: token.text }
      } else if (this.take('[')) {
        const index = this.or()
        this.need(']')
        node = { kind: 'index', object: node, index }
      } else if (this.take('(')) {
        node = { kind: 'call', callee: node, args: this.list(')') }
      } else return node
    }
  }
  private list(end: string): Node[] {
    const items: Node[] = []
    if (this.take(end)) return items
    do items.push(this.or())
    while (this.take(','))
    this.need(end)
    return items
  }
  private primary(): Node {
    const token = this.peek()
    this.at += 1
    if (token.type === 'value') return { kind: 'value', value: token.value }
    if (token.type === 'name') {
      if (token.text === 'true') return { kind: 'value', value: true }
      if (token.text === 'false') return { kind: 'value', value: false }
      if (token.text === 'null' || token.text === 'undefined') return { kind: 'value', value: null }
      if (!token.text.includes('-')) return { kind: 'name', name: token.text }
      // `due-date` is a property when the note has one, else a subtraction.
      const parts = token.text.split('-').map((name): Node => ({ kind: 'name', name }))
      return { kind: 'dashed', name: token.text, parts: parts.reduce((left, right) => ({ kind: 'binary', op: '-', left, right })) }
    }
    if (token.text === '(') {
      const node = this.or()
      this.need(')')
      return node
    }
    if (token.text === '[') return { kind: 'list', items: this.list(']') }
    if (token.text === '{') {
      const entries: Array<[string, Node]> = []
      if (this.take('}')) return { kind: 'object', entries }
      do {
        const key = this.peek()
        if (key.type !== 'name' && key.type !== 'value') throw new ExprError('A key is missing')
        this.at += 1
        this.need(':')
        entries.push([key.text, this.or()])
      } while (this.take(','))
      this.need('}')
      return { kind: 'object', entries }
    }
    throw new ExprError(token.type === 'end' ? 'The expression ends too early' : `Karto did not expect “${token.text}”`)
  }
}

/* ---------- running ---------- */

export function evaluateExpr(text: string, scope: ExprScope): unknown {
  return run(parseExpr(text), scope)
}

function run(node: Node, scope: ExprScope): unknown {
  switch (node.kind) {
    case 'value':
      return node.value
    case 'list':
      return node.items.map((item) => run(item, scope))
    case 'object':
      return Object.fromEntries(node.entries.map(([key, item]) => [key, run(item, scope)]))
    case 'name':
      return named(node.name, scope)
    case 'dashed':
      return scope.file && Object.hasOwn(scope.file.properties, node.name) ? typed(scope.file.properties[node.name]) : run(node.parts, scope)
    case 'member':
      return member(node, scope)
    case 'index': {
      const object = run(node.object, scope)
      const index = run(node.index, scope)
      if (Array.isArray(object) || typeof object === 'string') return object[Number(index)] ?? null
      return object instanceof Namespace ? object.get(textOf(index)) : field(object, textOf(index), scope)
    }
    case 'not':
      return !isTruthy(run(node.item, scope))
    case 'minus':
      return -numberOf(run(node.item, scope))
    case 'binary':
      return binary(node, scope)
    default:
      return call(node, scope)
  }
}

/** `note` and `formula`: names that only hold other names. */
class Namespace {
  constructor(readonly get: (name: string) => unknown) {}
}

function named(name: string, scope: ExprScope): unknown {
  if (scope.locals && Object.hasOwn(scope.locals, name)) return scope.locals[name]
  if (name === 'file') return scope.file ? new FileValue(scope.file) : null
  if (name === 'this') return scope.self ? new Self(scope.self) : null
  if (name === 'formula') return new Namespace(scope.formula)
  if (name === 'note') return new Namespace((key) => typed(scope.file?.properties[key]))
  if (name === 'tags' && scope.file && !Object.hasOwn(scope.file.properties, 'tags')) return scope.file.tags
  return typed(scope.file?.properties[name])
}

/** `this`: a file whose properties are read by name as well. */
class Self extends FileValue {}

function member(node: Extract<Node, { kind: 'member' }>, scope: ExprScope): unknown {
  const object = run(node.object, scope)
  if (object instanceof Namespace) return object.get(node.name)
  return field(object, node.name, scope)
}

function field(object: unknown, name: string, scope: ExprScope): unknown {
  if (object === null || object === undefined) return null
  if (object instanceof Self) {
    if (name === 'file') return new FileValue(object.file)
    if (Object.hasOwn(object.file.properties, name)) return typed(object.file.properties[name])
    return fileField(object.file, name, scope)
  }
  if (object instanceof FileValue) return fileField(object.file, name, scope)
  if (object instanceof DateValue) {
    const { date } = object
    switch (name) {
      case 'year': return date.getFullYear()
      case 'month': return date.getMonth() + 1
      case 'day': return date.getDate()
      case 'hour': return date.getHours()
      case 'minute': return date.getMinutes()
      case 'second': return date.getSeconds()
      case 'millisecond': return date.getMilliseconds()
      default: return null
    }
  }
  if (object instanceof DurationValue) {
    const ms = object.ms + object.months * 30 * DAY
    const units: Record<string, number> = { years: 365 * DAY, months: 30 * DAY, weeks: 7 * DAY, days: DAY, hours: 3_600_000, minutes: 60_000, seconds: 1000, milliseconds: 1 }
    return units[name] ? ms / units[name] : null
  }
  if (name === 'length' && (typeof object === 'string' || Array.isArray(object))) return object.length
  if (isPlain(object)) return Object.hasOwn(object, name) ? typed(object[name]) : null
  return null
}

export function fileField(file: ExprFile, name: string, scope: ExprScope): unknown {
  switch (name) {
    case 'name': return file.name
    case 'basename': return file.ext && file.name.toLowerCase().endsWith(`.${file.ext.toLowerCase()}`) ? file.name.slice(0, -file.ext.length - 1) : file.name
    case 'path': return file.path
    case 'folder': return file.folder
    case 'ext': return file.ext
    case 'size': return file.size ?? null
    case 'ctime': return file.ctime === undefined ? null : new DateValue(new Date(file.ctime), true)
    case 'mtime': return file.mtime === undefined ? null : new DateValue(new Date(file.mtime), true)
    case 'tags': return file.tags
    case 'properties': return file.properties
    case 'file': return new FileValue(file)
    case 'links': return linksOf(file, file.links ?? [], scope)
    case 'embeds': return linksOf(file, file.embeds ?? [], scope)
    case 'backlinks': return scope.backlinks(file).map((item) => new LinkValue(item.path, null, false))
    default: return null
  }
}

function linksOf(file: ExprFile, targets: readonly string[], scope: ExprScope): LinkValue[] {
  return [...new Set(targets.map((target) => scope.find(target, file)?.path ?? target))].map((path) => new LinkValue(path, null, false))
}

const LINK_TEXT = /^!?\[\[([^\]\n]+)\]\]$/

/** A property's value as the language sees it: an ISO date is a date, `[[a link]]` a link, an address a link out. */
export function typed(value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return new DateValue(value, true)
  if (Array.isArray(value)) return value.map(typed)
  if (typeof value !== 'string') return value
  return linkFrom(value) ?? dateFrom(value) ?? value
}

export function linkFrom(value: string): LinkValue | null {
  const text = value.trim()
  const wiki = LINK_TEXT.exec(text)
  if (wiki) {
    const [target, ...label] = wiki[1]!.split('|')
    return new LinkValue(target!.trim(), label.join('|').trim() || null, false)
  }
  if (/^https?:\/\/\S+$/i.test(text)) return new LinkValue(text, null, true)
  const markdown = /^\[([^\]\n]*)\]\((\S+)\)$/.exec(text)
  return markdown ? new LinkValue(markdown[2]!, markdown[1] || null, /^[a-z][a-z0-9+.-]*:/i.test(markdown[2]!)) : null
}

function dateFrom(value: string): DateValue | null {
  const found = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(value.trim())
  if (!found) return null
  const part = (index: number): number => Number(found[index] ?? 0)
  const date = found[7] ? new Date(value.trim().replace(' ', 'T')) : new Date(part(1), part(2) - 1, part(3), part(4), part(5), part(6))
  if (Number.isNaN(date.getTime()) || (!found[7] && date.getDate() !== part(3))) return null
  return new DateValue(date, found[4] !== undefined)
}

function binary(node: Extract<Node, { kind: 'binary' }>, scope: ExprScope): unknown {
  const left = run(node.left, scope)
  if (node.op === '&&') return isTruthy(left) ? run(node.right, scope) : left
  if (node.op === '||') return isTruthy(left) ? left : run(node.right, scope)
  const right = run(node.right, scope)
  switch (node.op) {
    case '==': return same(left, right, scope)
    case '!=': return !same(left, right, scope)
    case '<': return order(left, right, (result) => result < 0)
    case '<=': return order(left, right, (result) => result <= 0)
    case '>': return order(left, right, (result) => result > 0)
    case '>=': return order(left, right, (result) => result >= 0)
    case '+': return add(left, right, 1)
    case '-': return add(left, right, -1)
    case '*':
      if (left instanceof DurationValue) return new DurationValue(left.months * numberOf(right), left.ms * numberOf(right))
      return arithmetic(left, right, (a, b) => a * b)
    case '/':
      if (left instanceof DurationValue && !(right instanceof DurationValue)) return new DurationValue(left.months / numberOf(right), left.ms / numberOf(right))
      return arithmetic(left, right, (a, b) => (b === 0 ? null : a / b))
    default: return arithmetic(left, right, (a, b) => (b === 0 ? null : a % b))
  }
}

/** A sum with nothing in it has no answer; the cell stays empty instead of showing NaN. */
function arithmetic(left: unknown, right: unknown, work: (a: number, b: number) => number | null): number | null {
  if (left === null || right === null) return null
  return work(numberOf(left), numberOf(right))
}

const DAY = 86_400_000

function add(left: unknown, right: unknown, sign: 1 | -1): unknown {
  if (left instanceof DateValue) {
    if (right instanceof DateValue && sign === -1) return new DurationValue(0, left.date.getTime() - right.date.getTime())
    const by = right instanceof DurationValue ? right : typeof right === 'string' ? parseDuration(right) : null
    if (by) return shift(left, by, sign)
    if (sign === -1) throw new ExprError(`${textOf(right)} is not a length of time`)
  }
  if (left instanceof DurationValue) {
    if (right instanceof DateValue && sign === 1) return shift(right, left, 1)
    const by = right instanceof DurationValue ? right : typeof right === 'string' ? parseDuration(right) : null
    if (by) return new DurationValue(left.months + sign * by.months, left.ms + sign * by.ms)
  }
  if (sign === 1 && ![left, right].every((item) => item === null || typeof item === 'number' || typeof item === 'boolean')) return textOf(left) + textOf(right)
  return arithmetic(left, right, (a, b) => a + sign * b)
}

function shift(value: DateValue, by: DurationValue, sign: 1 | -1): DateValue {
  const date = new Date(value.date)
  if (by.months !== 0) {
    const day = date.getDate()
    date.setDate(1)
    date.setMonth(date.getMonth() + sign * by.months)
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()))
  }
  // Whole days move the calendar, so that a change of clocks does not turn midnight into 23:00.
  const days = Math.trunc(by.ms / DAY)
  date.setDate(date.getDate() + sign * days)
  const rest = by.ms - days * DAY
  date.setTime(date.getTime() + sign * rest)
  return new DateValue(date, value.hasTime || rest !== 0)
}

export function parseDuration(text: string): DurationValue | null {
  let months = 0
  let ms = 0
  let rest = text.trim()
  if (rest.length === 0) return null
  while (rest.length > 0) {
    const found = /^([+-]?\d+(?:\.\d+)?)\s*([A-Za-z]+)[\s,]*/.exec(rest)
    if (!found) return null
    const count = Number(found[1])
    const unit = found[2]!
    const name = unit === 'M' ? 'month' : unit.toLowerCase()
    if (/^(y|years?)$/.test(name)) months += 12 * count
    else if (/^months?$/.test(name)) months += count
    else if (/^(w|weeks?)$/.test(name)) ms += 7 * DAY * count
    else if (/^(d|days?)$/.test(name)) ms += DAY * count
    else if (/^(h|hours?)$/.test(name)) ms += 3_600_000 * count
    else if (/^(m|minutes?)$/.test(name)) ms += 60_000 * count
    else if (/^(s|seconds?)$/.test(name)) ms += 1000 * count
    else return null
    rest = rest.slice(found[0].length)
  }
  return new DurationValue(months, ms)
}

function same(left: unknown, right: unknown, scope: ExprScope): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  if (left instanceof DateValue || right instanceof DateValue) {
    const a = asDate(left)
    const b = asDate(right)
    return a !== null && b !== null && a.date.getTime() === b.date.getTime()
  }
  if (left instanceof DurationValue && right instanceof DurationValue) return left.months === right.months && left.ms === right.ms
  if (isPointer(left) || isPointer(right)) {
    const a = pointed(left, scope)
    const b = pointed(right, scope)
    if (a && b) return a.path === b.path
    return pointerText(left) === pointerText(right)
  }
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => same(item, right[index], scope))
  if (typeof left === 'boolean' || typeof right === 'boolean') return String(left) === String(right)
  if (typeof left === 'number' || typeof right === 'number') return textOf(left).trim() !== '' && textOf(right).trim() !== '' && Number(textOf(left)) === Number(textOf(right))
  if (typeof left === 'string' && typeof right === 'string') return left === right
  return false
}

function isPointer(value: unknown): value is LinkValue | FileValue {
  return value instanceof LinkValue || value instanceof FileValue
}

function pointed(value: unknown, scope: ExprScope): ExprFile | null {
  if (value instanceof FileValue) return value.file
  if (value instanceof LinkValue) return value.external ? null : scope.find(value.target, scope.file)
  if (typeof value !== 'string') return null
  const link = linkFrom(value)
  return link?.external ? null : scope.find(link?.target ?? value, scope.file)
}

function pointerText(value: unknown): string {
  if (value instanceof FileValue) return value.file.path.toLowerCase()
  if (value instanceof LinkValue) return value.target.toLowerCase()
  return textOf(value).toLowerCase()
}

function asDate(value: unknown): DateValue | null {
  return value instanceof DateValue ? value : typeof value === 'string' ? dateFrom(value) : null
}

/** A comparison with something absent is false either way. */
function order(left: unknown, right: unknown, test: (result: number) => boolean): boolean {
  if (left === null || right === null || left === '' || right === '') return false
  return test(compareExpr(left, right))
}

/** The order of two values that are both there: dates by time, numbers by size, the rest by text. */
export function compareExpr(left: unknown, right: unknown): number {
  if (left instanceof DateValue || right instanceof DateValue) {
    const a = asDate(left)
    const b = asDate(right)
    if (a && b) return a.date.getTime() - b.date.getTime()
  }
  if (left instanceof DurationValue || right instanceof DurationValue) {
    const a = left instanceof DurationValue ? left : typeof left === 'string' ? parseDuration(left) : null
    const b = right instanceof DurationValue ? right : typeof right === 'string' ? parseDuration(right) : null
    if (a && b) return a.ms + a.months * 30 * DAY - (b.ms + b.months * 30 * DAY)
  }
  const a = textOf(left).trim()
  const b = textOf(right).trim()
  if (a !== '' && b !== '' && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) return Number(a) - Number(b)
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })
}

export function isTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  return !(value === null || value === undefined || value === '' || value === false || value === 0 || Number.isNaN(value))
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  return isPlain(value) && Object.keys(value).length === 0
}

export function textOf(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') return String(Number(value.toPrecision(15)))
  if (Array.isArray(value)) return value.map(textOf).filter((item) => item.length > 0).join(', ')
  if (value instanceof Date) return new DateValue(value, true).toString()
  if (isPlain(value)) return JSON.stringify(value)
  return String(value)
}

function numberOf(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (value instanceof DateValue) return value.date.getTime()
  if (value instanceof DurationValue) return value.ms + value.months * 30 * DAY
  const number = textOf(value).trim() === '' ? Number.NaN : Number(textOf(value))
  if (Number.isNaN(number)) throw new ExprError(`${textOf(value) || 'An empty value'} is not a number`)
  return number
}

/* ---------- functions ---------- */

function call(node: Extract<Node, { kind: 'call' }>, scope: ExprScope): unknown {
  const { callee } = node
  if (callee.kind === 'name' || callee.kind === 'dashed') return globalCall(callee.name, node.args, scope)
  if (callee.kind !== 'member') throw new ExprError('Only a named function can be called')
  const object = run(callee.object, scope)
  return method(object instanceof Namespace ? null : object, callee.name, node.args, scope)
}

function globalCall(name: string, args: Node[], scope: ExprScope): unknown {
  if (name === 'if') return isTruthy(run(args[0] ?? { kind: 'value', value: null }, scope)) ? run(args[1] ?? { kind: 'value', value: null }, scope) : args[2] ? run(args[2], scope) : null
  const values = args.map((item) => run(item, scope))
  const first = values[0] ?? null
  switch (name) {
    case 'now': return new DateValue(scope.now, true)
    case 'today': return new DateValue(new Date(scope.now.getFullYear(), scope.now.getMonth(), scope.now.getDate()), false)
    case 'date': {
      if (first === null) return null
      const date = asDate(first) ?? (typeof first === 'number' ? new DateValue(new Date(first), true) : null)
      if (!date) throw new ExprError(`${textOf(first)} is not a date`)
      return date
    }
    case 'duration': {
      const length = first instanceof DurationValue ? first : parseDuration(textOf(first))
      if (!length) throw new ExprError(`${textOf(first)} is not a length of time`)
      return length
    }
    case 'number': return first === null ? null : numberOf(first)
    case 'list': return Array.isArray(first) ? first : first === null ? [] : [first]
    case 'min': return Math.min(...values.filter((item) => item !== null).map(numberOf))
    case 'max': return Math.max(...values.filter((item) => item !== null).map(numberOf))
    case 'random': return Math.random()
    case 'link': {
      if (first === null) return null
      const display = values[1] === undefined || values[1] === null ? null : textOf(values[1]) || null
      if (first instanceof FileValue) return new LinkValue(first.file.path, display, false)
      const link = first instanceof LinkValue ? first : linkFrom(textOf(first)) ?? new LinkValue(textOf(first), null, false)
      return new LinkValue(link.target, display ?? link.display, link.external)
    }
    case 'file': {
      const file = pointed(first, scope)
      return file ? new FileValue(file) : null
    }
    case 'image': return first === null ? null : new ImageValue(first instanceof LinkValue ? first.target : first instanceof FileValue ? first.file.path : textOf(first))
    case 'icon': return new IconValue(textOf(first))
    // Markup is shown as its text: a note cannot put a page of its own inside Karto.
    case 'html': return textOf(first).replace(/<[^>]*>/g, '')
    case 'escapeHTML': return textOf(first).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
    default: throw new ExprError(`Karto has no function ${name}()`)
  }
}

function method(object: unknown, name: string, args: Node[], scope: ExprScope): unknown {
  // The three that run an expression over each item get it unread.
  if (name === 'filter' || name === 'map' || name === 'reduce') {
    const list = Array.isArray(object) ? object : object === null ? [] : [object]
    const each = args[0]
    if (!each) throw new ExprError(`${name}() needs an expression`)
    const inner = (locals: Record<string, unknown>): unknown => run(each, { ...scope, locals: { ...scope.locals, ...locals } })
    if (name === 'filter') return list.filter((value, index) => isTruthy(inner({ value, index })))
    if (name === 'map') return list.map((value, index) => inner({ value, index }))
    return list.reduce((acc: unknown, value, index) => inner({ acc, value, index }), args[1] ? run(args[1], scope) : null)
  }
  const values = args.map((item) => run(item, scope))
  const first = values[0] ?? null
  switch (name) {
    case 'isTruthy': return isTruthy(object)
    case 'isEmpty': return isEmpty(object)
    case 'isType': return typeName(object) === textOf(first).toLowerCase()
    case 'toString': return textOf(object)
  }
  if (object instanceof RegExp && name === 'matches') return new RegExp(object.source, object.flags.replace(/[gy]/g, '')).test(textOf(first))
  if (object instanceof FileValue) {
    const found = fileMethod(object.file, name, values, scope)
    if (found !== undefined) return found
  }
  if (object instanceof LinkValue && !object.external) {
    if (name === 'asFile') {
      const file = pointed(object, scope)
      return file ? new FileValue(file) : null
    }
    if (name === 'linksTo') {
      const file = pointed(object, scope)
      return file !== null && linksTo(file, first, scope)
    }
  }
  if (object instanceof DateValue) {
    if (name === 'date') return new DateValue(new Date(object.date.getFullYear(), object.date.getMonth(), object.date.getDate()), false)
    if (name === 'time') return formatMoment(object.date, 'HH:mm:ss')
    if (name === 'format') return formatMoment(object.date, textOf(first))
    if (name === 'relative') return relativeText(object.date, scope.now)
  }
  if (typeof object === 'number') {
    if (name === 'abs') return Math.abs(object)
    if (name === 'ceil') return Math.ceil(object)
    if (name === 'floor') return Math.floor(object)
    if (name === 'toFixed') return object.toFixed(Math.min(100, Math.max(0, numberOf(first ?? 0))))
    if (name === 'round') {
      const digits = first === null ? 0 : numberOf(first)
      return Number(`${Math.round(Number(`${object}e${digits}`))}e${-digits}`)
    }
  }
  if (Array.isArray(object)) {
    const has = (wanted: unknown): boolean => object.some((item) => same(item, wanted, scope))
    switch (name) {
      case 'contains': return has(first)
      case 'containsAll': return values.every(has)
      case 'containsAny': return values.some(has)
      case 'flat': return object.flat(Infinity)
      case 'join': return object.map(textOf).join(first === null ? ',' : textOf(first))
      case 'mean': {
        const numbers = object.filter((item): item is number => typeof item === 'number')
        return numbers.length === 0 ? null : numbers.reduce((total, item) => total + item, 0) / numbers.length
      }
      case 'reverse': return [...object].reverse()
      case 'slice': return object.slice(numberOf(first ?? 0), values[1] === undefined ? undefined : numberOf(values[1]))
      case 'sort': return [...object].sort((a, b) => (a === null ? 1 : b === null ? -1 : compareExpr(a, b)))
      case 'unique': return object.filter((item, index) => object.findIndex((other) => same(other, item, scope)) === index)
    }
  }
  if (isPlain(object)) {
    if (name === 'keys') return Object.keys(object)
    if (name === 'values') return Object.values(object).map(typed)
  }
  return stringMethod(object, name, values)
}

function stringMethod(object: unknown, name: string, values: unknown[]): unknown {
  const text = textOf(object)
  const first = values[0] ?? null
  const needle = textOf(first)
  switch (name) {
    // Asking an absent property is answered with no, never with an error.
    case 'contains': return object !== null && text.includes(needle)
    case 'containsAll': return object !== null && values.every((item) => text.includes(textOf(item)))
    case 'containsAny': return object !== null && values.some((item) => text.includes(textOf(item)))
    case 'startsWith': return object !== null && text.startsWith(needle)
    case 'endsWith': return object !== null && text.endsWith(needle)
  }
  const known = ['lower', 'upper', 'title', 'trim', 'reverse', 'repeat', 'slice', 'split', 'replace']
  if (object === null && [...known, 'format', 'relative', 'date', 'time', 'round', 'toFixed', 'abs', 'ceil', 'floor', 'join', 'sort', 'unique', 'flat', 'keys', 'values', 'asFile', 'linksTo', 'asLink', 'hasTag', 'hasLink', 'hasProperty', 'inFolder'].includes(name)) return null
  switch (name) {
    case 'lower': return text.toLowerCase()
    case 'upper': return text.toUpperCase()
    case 'title': return text.replace(/(^|\s)(\S)/gu, (_all, space: string, letter: string) => space + letter.toUpperCase())
    case 'trim': return text.trim()
    case 'reverse': return [...text].reverse().join('')
    case 'repeat': return text.repeat(Math.min(10_000, Math.max(0, Math.floor(numberOf(first ?? 0)))))
    case 'slice': return text.slice(numberOf(first ?? 0), values[1] === undefined ? undefined : numberOf(values[1]))
    case 'split': {
      const parts = text.split(first instanceof RegExp ? first : needle)
      return values[1] === undefined ? parts : parts.slice(0, numberOf(values[1]))
    }
    case 'replace': return first instanceof RegExp ? text.replace(first, textOf(values[1])) : text.split(needle).join(textOf(values[1]))
    default: throw new ExprError(`Karto has no function ${name}() for ${typeName(object) === 'null' ? 'an empty value' : `a ${typeName(object)}`}`)
  }
}

function fileMethod(file: ExprFile, name: string, values: unknown[], scope: ExprScope): unknown {
  const first = values[0] ?? null
  switch (name) {
    case 'asLink': return new LinkValue(file.path, first === null ? null : textOf(first), false)
    case 'hasLink': return linksTo(file, first, scope)
    case 'hasProperty': return Object.hasOwn(file.properties, textOf(first))
    case 'hasTag': {
      const wanted = values.map((item) => textOf(item).trim().replace(/^#/, '').toLowerCase())
      return file.tags.some((tag) => wanted.some((item) => tag.toLowerCase() === item || tag.toLowerCase().startsWith(`${item}/`)))
    }
    case 'inFolder': {
      const folder = textOf(first).replace(/^\/+|\/+$/g, '')
      return folder.length === 0 || file.folder === folder || file.folder.startsWith(`${folder}/`)
    }
    default: return undefined
  }
}

function linksTo(file: ExprFile, target: unknown, scope: ExprScope): boolean {
  const wanted = pointed(target, scope)
  const written = pointerText(target).replace(/\.md$/, '')
  return (file.links ?? []).some((link) => {
    const found = scope.find(link, file)
    return found && wanted ? found.path === wanted.path : !found && !wanted && link.toLowerCase() === written
  })
}

function typeName(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) return 'list'
  if (value instanceof DateValue) return 'date'
  if (value instanceof DurationValue) return 'duration'
  if (value instanceof LinkValue) return value.external ? 'url' : 'link'
  if (value instanceof FileValue) return 'file'
  if (value instanceof ImageValue) return 'image'
  if (value instanceof IconValue) return 'icon'
  if (value instanceof RegExp) return 'regexp'
  return typeof value
}

/* ---------- dates as text ---------- */

/** The tokens of Moment.js that notes use, English names; text in square brackets is kept as written. */
export function formatMoment(date: Date, format: string): string {
  const pad = (value: number, length = 2): string => String(value).padStart(length, '0')
  const month = date.toLocaleDateString('en-US', { month: 'long' })
  const weekday = date.toLocaleDateString('en-US', { weekday: 'long' })
  const ordinal = (value: number): string => `${value}${value % 100 >= 11 && value % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][value % 10] ?? 'th'}`
  const hours = date.getHours()
  const iso = isoWeek(date)
  const offset = -date.getTimezoneOffset()
  const zone = `${offset < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  const yearDay = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / DAY) + 1
  const tokens: Record<string, () => string> = {
    YYYY: () => pad(date.getFullYear(), 4), YY: () => pad(date.getFullYear() % 100), Y: () => String(date.getFullYear()),
    GGGG: () => pad(iso.year, 4), GG: () => pad(iso.year % 100), gggg: () => pad(iso.year, 4), gg: () => pad(iso.year % 100),
    Qo: () => ordinal(Math.floor(date.getMonth() / 3) + 1), Q: () => String(Math.floor(date.getMonth() / 3) + 1),
    MMMM: () => month, MMM: () => month.slice(0, 3), MM: () => pad(date.getMonth() + 1), Mo: () => ordinal(date.getMonth() + 1), M: () => String(date.getMonth() + 1),
    WW: () => pad(iso.week), Wo: () => ordinal(iso.week), W: () => String(iso.week), ww: () => pad(iso.week), wo: () => ordinal(iso.week), w: () => String(iso.week),
    DDDD: () => pad(yearDay, 3), DDD: () => String(yearDay), DD: () => pad(date.getDate()), Do: () => ordinal(date.getDate()), D: () => String(date.getDate()),
    dddd: () => weekday, ddd: () => weekday.slice(0, 3), dd: () => weekday.slice(0, 2), d: () => String(date.getDay()), E: () => String(date.getDay() || 7), e: () => String(date.getDay()),
    HH: () => pad(hours), H: () => String(hours), hh: () => pad(hours % 12 || 12), h: () => String(hours % 12 || 12), kk: () => pad(hours || 24), k: () => String(hours || 24),
    mm: () => pad(date.getMinutes()), m: () => String(date.getMinutes()), ss: () => pad(date.getSeconds()), s: () => String(date.getSeconds()), SSS: () => pad(date.getMilliseconds(), 3),
    A: () => (hours < 12 ? 'AM' : 'PM'), a: () => (hours < 12 ? 'am' : 'pm'),
    ZZ: () => zone.replace(':', ''), Z: () => zone, X: () => String(Math.floor(date.getTime() / 1000)), x: () => String(date.getTime()),
    LLLL: () => `${weekday}, ${month} ${date.getDate()}, ${date.getFullYear()}`, LL: () => `${month} ${date.getDate()}, ${date.getFullYear()}`, L: () => `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`,
  }
  return format.replace(/\[([^\]]*)\]|YYYY|YY|Y|GGGG|GG|gggg|gg|Qo|Q|MMMM|MMM|MM|Mo|M|WW|Wo|W|ww|wo|w|DDDD|DDD|DD|Do|D|dddd|ddd|dd|d|E|e|HH|H|hh|h|kk|k|mm|m|ss|s|SSS|A|a|ZZ|Z|X|x|LLLL|LL|L/g, (token, literal: string | undefined) => (literal !== undefined ? literal : tokens[token]?.() ?? token))
}

function isoWeek(date: Date): { year: number; week: number } {
  const thursday = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7))
  const year = thursday.getUTCFullYear()
  return { year, week: Math.ceil(((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY + 1) / 7) }
}

function amount(ms: number): string {
  const seconds = Math.abs(ms) / 1000
  const say = (count: number, unit: string): string => (count === 1 ? `${unit === 'hour' ? 'an' : 'a'} ${unit}` : `${count} ${unit}s`)
  if (seconds < 45) return 'a few seconds'
  if (seconds < 2700) return say(Math.max(1, Math.round(seconds / 60)), 'minute')
  if (seconds < 79_200) return say(Math.max(1, Math.round(seconds / 3600)), 'hour')
  const days = seconds / 86_400
  if (days < 26) return say(Math.max(1, Math.round(days)), 'day')
  if (days < 320) return say(Math.max(1, Math.round(days / 30.44)), 'month')
  return say(Math.max(1, Math.round(days / 365.25)), 'year')
}

function relativeText(date: Date, now: Date): string {
  const difference = date.getTime() - now.getTime()
  return difference > 0 ? `in ${amount(difference)}` : `${amount(difference)} ago`
}

function durationText(value: DurationValue): string {
  return amount(value.ms + value.months * 30 * DAY)
}
