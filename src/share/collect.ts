/**
 * Gathers what a link shows: the shared page and the pages inside it, or a base, the pages it shows and the pages
 * inside those. The filtering happens here, on the Mac, before anything is sealed: a base's filters are worked out
 * and replaced by the list of its rows, a link to a page outside the share becomes its words, comments and Karto's
 * own keys are taken out, and every path is cut to the share's own.
 */
import { lstatSync, readFileSync } from 'node:fs'
import { parse as parseYaml } from 'yaml'
import { kindsOf } from '../domain/base-kinds'
import { coverOf, inBase, noteMatches, parseBase, viewRows, type BaseDefinition, type BaseNote } from '../domain/bases'
import { splitFrontmatter } from '../domain/frontmatter-split'
import { withoutComments } from '../domain/markdown-view'
import { orderReader } from '../domain/page-files'
import { folderOf, nameOf, pageTree, type PageNode } from '../domain/pages'
import { markdownTarget } from '../domain/tags'
import { titleLine } from '../domain/title-line'
import { resolveVaultImage } from '../domain/vault-asset'
import { MAX_NOTE_BYTES, resolveVaultRelative } from '../domain/vault-tree'
import { parseWikiTarget, resolveWikiPath } from '../domain/wiki-link'
import { assetEmbedPath } from '../shared/images'
import type { ShareBundle, SharedBase, SharedFile, SharedPage } from './bundle'
import { MAX_SHARE_BYTES, MAX_SHARED_FILE_BYTES, MAX_SHARED_FILES, MAX_SHARED_PAGES } from './protocol'

export interface CollectedFile {
  absolute: string
  bytes: number
}

export interface Collected {
  bundle: ShareBundle
  /** The files to send, by their id in the bundle. */
  files: Map<string, CollectedFile>
  /** Files left out for their size. */
  skipped: number
  /** The properties that can be changed through a link and written back as they are. */
  editable: string[]
  /** The notes behind the share's own paths. */
  paths: Map<string, string>
}

/** Why a page cannot be shared, in words for the person. */
export class ShareError extends Error {}

const HIDDEN_KEYS = new Set(['pages', 'karto', 'flow'])
/** A note's identity and name: never changed through a link. */
const FIXED_KEYS = new Set(['id', 'title', 'type', 'aliases'])
const BASE = /\.base$/i
const NOTE = /\.md$/i
const lower = (value: string): string => value.normalize('NFC').toLowerCase()
const isInside = (path: string, folder: string): boolean => lower(path).startsWith(`${lower(folder)}/`)

/** `all` is every file of the vault as a base sees it; `fileId` names a file on the server from what is in it. */
export function collectShare(vaultRoot: string, rootPath: string, all: readonly BaseNote[], fileId: (file: CollectedFile) => string): Collected {
  const byPath = new Map(all.map((note) => [lower(note.path), note]))
  const root = byPath.get(lower(rootPath))
  if (!root || !(NOTE.test(root.path) || BASE.test(root.path))) throw new ShareError('Karto cannot find this page in the folder')
  const isBase = BASE.test(root.path)
  const noteFiles = all.filter((note) => NOTE.test(note.path)).map((note) => note.path)
  const folders = foldersOf(all)
  const orderOf = orderReader(vaultRoot)

  // The pages: the shared one, or the rows of the shared base, each with what lies in its folder.
  const nodes = new Map<string, PageNode>()
  const keep = (node: PageNode): void => {
    if (!nodes.has(lower(node.notePath))) nodes.set(lower(node.notePath), node)
    node.children.forEach(keep)
  }
  const rootBase = isBase ? readBaseFile(vaultRoot, root.path) : null
  const rootRows = rootBase ? shownRows(all, rootBase, root) : []
  const starts = isBase ? rootRows.filter((row) => NOTE.test(row.path)) : [root]
  if (starts.length > MAX_SHARED_PAGES) throw new ShareError(`This page shows ${starts.length} pages, and a link holds up to ${MAX_SHARED_PAGES}`)
  for (const start of starts) {
    if (nodes.has(lower(start.path))) continue
    const under = folderOf(start.path)
    keep(pageTree({ notePath: start.path, folderPath: under }, nameOf(start.path), { notes: noteFiles.filter((path) => isInside(path, under)), folders: folders.filter((path) => isInside(path, under)) }, orderOf, true))
  }
  if (nodes.size > MAX_SHARED_PAGES) throw new ShareError(`There are ${nodes.size} pages inside, and a link holds up to ${MAX_SHARED_PAGES}`)
  const pageFolders = [...nodes.values()].map((node) => node.folderPath)
  const bases = all.filter((note) => BASE.test(note.path) && (note === root || pageFolders.some((folder) => isInside(note.path, folder) || lower(note.path) === lower(`${folder}.base`))))
  const rootRowPaths = new Set(rootRows.map((row) => lower(row.path)))
  const inScope = (path: string): boolean => nodes.has(lower(path)) || rootRowPaths.has(lower(path)) || pageFolders.some((folder) => isInside(path, folder))

  // The share's own paths.
  const above = root.path.includes('/') ? root.path.slice(0, root.path.lastIndexOf('/') + 1) : ''
  const given = new Map<string, string>()
  const taken = new Set<string>()
  const aliasOf = (path: string): string => {
    const known = given.get(lower(path))
    if (known) return known
    const wanted = lower(path).startsWith(lower(above)) ? path.slice(above.length) : path.split('/').pop() ?? path
    const alias = unique(wanted, taken)
    given.set(lower(path), alias)
    return alias
  }
  aliasOf(root.path)
  for (const node of nodes.values()) aliasOf(node.notePath)

  const files = new Map<string, CollectedFile>()
  const sharedFiles: Record<string, SharedFile> = {}
  const fileAliases = new Map<string, string>()
  const skippedFiles = new Set<string>()
  let total = 0
  /** A picture or another file a page shows, by its name in the share; null when there is no such file. */
  const fileOf = (target: string, from: string): string | null => {
    const found = resolveVaultImage(vaultRoot, from, target)
    if (!found.ok) return null
    const known = fileAliases.get(found.absolute)
    if (known) return known
    const alias = unique(`files/${found.relativePath.split('/').pop() ?? 'file'}`, taken)
    fileAliases.set(found.absolute, alias)
    const bytes = lstatSync(found.absolute).size
    if (bytes > MAX_SHARED_FILE_BYTES || total + bytes > MAX_SHARE_BYTES || files.size >= MAX_SHARED_FILES) {
      skippedFiles.add(alias)
      sharedFiles[alias] = { id: null, mime: found.mime }
      return alias
    }
    total += bytes
    const file = { absolute: found.absolute, bytes }
    const id = fileId(file)
    files.set(id, file)
    sharedFiles[alias] = { id, mime: found.mime }
    return alias
  }
  /** The page or base in the share that a link means, or null when it leads out of it. */
  const pageOf = (target: string, from: string): string | null => {
    const parsed = parseWikiTarget(target)
    if (parsed.path.length === 0) return aliasOf(from)
    if (BASE.test(parsed.path)) {
      const wanted = lower(parsed.path.replace(/^\/+/, ''))
      const found = bases.find((base) => lower(base.path) === wanted) ?? bases.find((base) => lower(base.path).endsWith(`/${wanted}`))
      return found ? aliasOf(found.path) : null
    }
    const found = resolveWikiPath(parsed.path, from, noteFiles)
    return found && nodes.has(lower(found)) ? aliasOf(found) : null
  }
  const wiki = (inner: string, embed: boolean, from: string, inTable: boolean): string => {
    const parsed = parseWikiTarget(inner)
    if (embed && assetEmbedPath(inner)) {
      const alias = fileOf(inner, from)
      if (!alias) return parsed.label.split('/').pop() ?? ''
      if (/\.pdf$/i.test(alias)) return `[${escapeLabel(alias.slice('files/'.length))}](/${encodeAddress(alias)})`
      const size = /\\?\|\s*\d+(?:x\d+)?\s*$/.exec(inner)?.[0] ?? ''
      return `![[${alias}${size}]]`
    }
    const anchor = parsed.blockId ? `#^${parsed.blockId}` : parsed.heading ? `#${parsed.heading}` : ''
    const own = inner.includes('|') || parsed.path.length === 0
    const label = own ? parsed.label : `${(parsed.path.split('/').pop() ?? parsed.path).replace(BASE, '')}${parsed.heading ? ` > ${parsed.heading}` : ''}`
    const alias = pageOf(inner, from)
    if (!alias) return label
    return `${embed ? '!' : ''}[[/${alias.replace(NOTE, '')}${anchor}${inTable ? '\\|' : '|'}${label}]]`
  }
  const address = (label: string, raw: string, picture: boolean, from: string): string => {
    const href = raw.replace(/^<|>$/g, '')
    if (/^(?:https?|mailto|tel):/i.test(href)) return `${picture ? '!' : ''}[${label}](${raw})`
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return label
    if (href.startsWith('#')) return `[${label}](${raw})`
    let plain = href
    try {
      plain = decodeURIComponent(href)
    } catch {
      // A stray percent sign: the address as written.
    }
    if (picture) {
      const alias = fileOf(plain, from)
      return alias ? `![${label}](${encodeAddress(alias)})` : label
    }
    const target = markdownTarget(href, from)
    const alias = target ? pageOf(`/${target}`, from) ?? pageOf(plain, from) : null
    const heading = plain.includes('#') ? plain.slice(plain.indexOf('#')) : ''
    return alias ? `[${label}](/${encodeAddress(`${alias.replace(NOTE, '')}${heading}`)})` : label
  }
  const rewriteLine = (text: string, from: string, inTable: boolean): string => text.replace(LINKS, (whole, code: string | undefined, _ticks: string | undefined, bang: string | undefined, inner: string | undefined, mark: string | undefined, label: string | undefined, href: string | undefined) => {
    if (code !== undefined) return whole
    if (inner !== undefined) return wiki(inner, bang === '!', from, inTable)
    return address(label ?? '', href ?? '', mark === '!', from)
  })
  const rewrite = (text: string, from: string): string => {
    const out: string[] = []
    let fence: { mark: string; base: string[] | null } | null = null
    for (const line of withoutComments(text).split(/\r?\n/)) {
      const mark = /^[ \t>]*(```+|~~~+)\s*(\S*)/.exec(line)
      if (fence) {
        if (mark && mark[1]!.startsWith(fence.mark) && mark[2] === '') {
          if (fence.base) out.push(blockBase(fence.base.join('\n'), from))
          out.push(line)
          fence = null
        } else if (fence.base) fence.base.push(line)
        else out.push(line)
        continue
      }
      if (mark) {
        fence = { mark: mark[1]!, base: mark[2]!.toLowerCase() === 'base' ? [] : null }
        out.push(line)
        continue
      }
      out.push(rewriteLine(line, from, /^[ \t>]*\|/.test(line)))
    }
    if (fence?.base) out.push(blockBase(fence.base.join('\n'), from))
    return out.join('\n')
  }
  /** A property's value with its links and pictures the share's own. */
  const value = (raw: unknown, from: string): unknown => {
    if (Array.isArray(raw)) return raw.map((item) => value(item, from))
    if (raw instanceof Date) return raw.toISOString().slice(0, 10)
    if (typeof raw === 'object' && raw !== null) return Object.fromEntries(Object.entries(raw).map(([key, item]) => [key, value(item, from)]))
    return typeof raw === 'string' ? rewriteLine(raw, from, false) : raw
  }
  const properties = (raw: Record<string, unknown>, from: string): Record<string, unknown> => (
    Object.fromEntries(Object.entries(raw).filter(([key]) => !HIDDEN_KEYS.has(key)).map(([key, item]) => [key, value(item, from)]))
  )

  const sharedBases: SharedBase[] = []
  /** A base with its rows worked out: only the ones the share holds, and no filter left to read. */
  const shareBase = (path: string, title: string, base: BaseDefinition, self: BaseNote | null): void => {
    const seen = inBase(all, base, self)
    const members = seen.filter((note) => noteMatches(note, base.filters) && inScope(note.path))
    const shown = new Map<string, BaseNote>()
    const views = base.views.map((view) => {
      const rows = viewRows(members, { ...base, filters: null }, view)
      for (const row of rows) shown.set(row.path, row)
      return { ...view, filters: { kind: 'paths' as const, paths: rows.map((row) => aliasOf(row.path)) } }
    })
    const covers = new Set(base.views.map((view) => view.image).filter((name): name is string => name !== null))
    const linked = (targets: readonly string[] | undefined, from: string): string[] => (targets ?? []).map((target) => pageOf(target, from)).filter((alias): alias is string => alias !== null).map((alias) => alias.replace(NOTE, ''))
    const notes = [...shown.values()].map((row): BaseNote => {
      const own = properties(row.properties, row.path)
      for (const name of covers) {
        const cover = coverOf(row, name)
        if (cover?.kind !== 'image' || cover.external || own[name] === undefined) continue
        const alias = fileOf(cover.target, row.path)
        if (alias) own[name] = alias
        else delete own[name]
      }
      const alias = aliasOf(row.path)
      return {
        path: alias,
        name: row.name,
        folder: alias.includes('/') ? alias.slice(0, alias.lastIndexOf('/')) : '',
        ext: row.ext,
        tags: [...row.tags],
        properties: own,
        links: linked(row.links, row.path),
        embeds: linked(row.embeds, row.path),
        ...(row.size === undefined ? {} : { size: row.size, ctime: row.ctime, mtime: row.mtime }),
      }
    })
    sharedBases.push({ path, title, base: { ...base, filters: null, views }, notes })
  }
  const blockBase = (source: string, from: string): string => {
    const path = unique('block', taken)
    let parsed: unknown = null
    try {
      parsed = parseYaml(source)
    } catch {
      // Not YAML: an empty base, as good as the note shows it.
    }
    shareBase(path, '', parseBase(parsed), byPath.get(lower(from)) ?? null)
    return path
  }

  for (const file of bases) {
    const base = file === root && rootBase ? rootBase : readBaseFile(vaultRoot, file.path)
    shareBase(aliasOf(file.path), nameOf(file.path).replace(BASE, ''), base, file)
  }
  const pages = [...nodes.values()].map((node): SharedPage => {
    const text = (node.hasNote ? readPage(vaultRoot, node.notePath) : '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
    const split = splitFrontmatter(text)
    const body = split ? split.rest.replace(/^---[^\n]*\n?/, '') : text
    const repeated = titleLine(body, node.title)
    return {
      path: aliasOf(node.notePath),
      title: node.title,
      text: rewrite(repeated ? `${body.slice(0, repeated.from)}${body.slice(repeated.to)}` : body, node.notePath),
      properties: properties(byPath.get(lower(node.notePath))?.properties ?? {}, node.notePath),
      children: node.children.map((child) => aliasOf(child.notePath)),
    }
  })
  // A property goes back into the notes as it came, so one with a link or a picture in it stays as it is.
  const whole = (raw: unknown, from: string): boolean => (Array.isArray(raw) ? raw.every((item) => whole(item, from)) : typeof raw === 'string' ? rewriteLine(raw, from, false) === raw : typeof raw !== 'object' || raw === null || raw instanceof Date)
  const own = [...nodes.values()].map((node) => byPath.get(lower(node.notePath))).filter((note): note is BaseNote => note !== undefined)
  const placed = new Set(sharedBases.flatMap(({ base }) => base.views.flatMap((view) => [view.groupBy?.property, view.dateProperty])).concat('status'))
  const editable = [...kindsOf(own).entries()]
    .filter(([key, meta]) => !HIDDEN_KEYS.has(key) && !FIXED_KEYS.has(key) && !/[:#\n\r\t]/.test(key) && !/^(?:file|formula|note)\./.test(key) && (meta.kind !== 'text' || placed.has(key)))
    .filter(([key]) => own.every((note) => whole(note.properties[key], note.path)))
    .map(([key]) => key)
  return {
    editable,
    paths: new Map([...nodes.values()].filter((node) => node.hasNote).map((node) => [aliasOf(node.notePath), node.notePath])),
    bundle: { v: 1, title: nameOf(root.path).replace(BASE, ''), kind: isBase ? 'base' : 'page', root: aliasOf(root.path), pages, bases: sharedBases, files: sharedFiles },
    files,
    skipped: skippedFiles.size,
  }
}

// Code in the line (left alone), `[[…]]` and `![[…]]`, `[…](…)` and `![…](…)`.
const LINKS = /((`+)(?!`).+?(?<!`)\2(?!`))|(!?)\[\[([^\]\n]+)\]\]|(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((<[^>\n]+>|[^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*)(?:\s+"[^"\n]*")?\)/g

function shownRows(all: readonly BaseNote[], base: BaseDefinition, self: BaseNote): BaseNote[] {
  const seen = inBase(all, base, self)
  const rows = new Map<string, BaseNote>()
  for (const view of base.views) for (const row of viewRows(seen, base, view)) rows.set(row.path, row)
  return [...rows.values()]
}

function foldersOf(all: readonly BaseNote[]): string[] {
  const folders = new Set<string>()
  for (const note of all) {
    let folder = note.folder
    while (folder.length > 0 && !folders.has(folder)) {
      folders.add(folder)
      folder = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : ''
    }
  }
  return [...folders]
}

function readBaseFile(vaultRoot: string, path: string): BaseDefinition {
  try {
    return parseBase(parseYaml(readFileSync(resolveVaultRelative(vaultRoot, path), 'utf8')))
  } catch {
    throw new ShareError(`Karto cannot read ${path.split('/').pop() ?? path}`)
  }
}

function readPage(vaultRoot: string, path: string): string {
  const name = nameOf(path)
  try {
    const absolute = resolveVaultRelative(vaultRoot, path)
    if (lstatSync(absolute).size > MAX_NOTE_BYTES) throw new ShareError(`“${name}” is too large to share`)
    return readFileSync(absolute, 'utf8')
  } catch (error) {
    throw error instanceof ShareError ? error : new ShareError(`Karto cannot read “${name}”`)
  }
}

/** The name, or the same name with a number when the share already has it. */
function unique(wanted: string, taken: Set<string>): string {
  const dot = wanted.lastIndexOf('.')
  const cut = dot > wanted.lastIndexOf('/') + 1 ? dot : wanted.length
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? wanted : `${wanted.slice(0, cut)} ${index}${wanted.slice(cut)}`
    if (taken.has(lower(name))) continue
    taken.add(lower(name))
    return name
  }
}

function escapeLabel(text: string): string {
  return text.replace(/[[\]]/g, '')
}

function encodeAddress(path: string): string {
  return encodeURI(path).replace(/[()]/g, (sign) => (sign === '(' ? '%28' : '%29'))
}
