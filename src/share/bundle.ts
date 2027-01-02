/**
 * What a shared link holds: one page, or one base, and everything inside it. The shape that travels; collect.ts
 * makes it on the Mac and the viewer draws it in a browser. Paths here are the share's own: nothing above the
 * shared page is named, and nothing beside it is mentioned.
 */
import type { BaseDefinition, BaseNote } from '../domain/bases'

export interface SharedPage {
  path: string
  title: string
  /** The page's Markdown without its properties and comments. */
  text: string
  properties: Record<string, unknown>
  /** The pages inside, in their order. */
  children: string[]
}

export interface SharedBase {
  path: string
  title: string
  base: BaseDefinition
  notes: BaseNote[]
}

export interface SharedFile {
  /** The sealed file's name on the server; null when it is too large to share. */
  id: string | null
  mime: string
}

export interface ShareBundle {
  v: 1
  title: string
  kind: 'page' | 'base'
  /** The page or base the link opens. */
  root: string
  pages: SharedPage[]
  bases: SharedBase[]
  files: Record<string, SharedFile>
  /** The properties whoever has the link may change; not there when the link is only to read. */
  editable?: string[]
}
