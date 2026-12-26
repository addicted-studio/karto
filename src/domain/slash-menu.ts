export interface SlashItem {
  id: string
  label: string
  insert: string
  cursor: number
  /** Done by the screen rather than by inserting text: `page` makes a page inside this one and links it here. */
  action?: 'page'
}

/** Offered only where the note is a page: a new page inside it, linked where the cursor is. */
export const PAGE_ITEM: SlashItem = { id: 'page', label: 'Page inside', insert: '', cursor: 0, action: 'page' }

export const SLASH_ITEMS: readonly SlashItem[] = [
  { id: 'h1', label: 'Heading 1', insert: '# ', cursor: 2 },
  { id: 'h2', label: 'Heading 2', insert: '## ', cursor: 3 },
  { id: 'h3', label: 'Heading 3', insert: '### ', cursor: 4 },
  { id: 'list', label: 'Bullet list', insert: '- ', cursor: 2 },
  { id: 'check', label: 'Checklist', insert: '- [ ] ', cursor: 6 },
  { id: 'quote', label: 'Quote', insert: '> ', cursor: 2 },
  { id: 'code', label: 'Code', insert: '```\n\n```', cursor: 4 },
  { id: 'divider', label: 'Divider', insert: '---', cursor: 3 },
]

export function slashQuery(textBeforeCursorOnLine: string): string | null {
  if (!textBeforeCursorOnLine.startsWith('/')) return null
  if (/\s/.test(textBeforeCursorOnLine)) return null
  return textBeforeCursorOnLine.slice(1)
}

export function slashItems(query: string, options: { pages?: boolean } = {}): SlashItem[] {
  const all = options.pages ? [PAGE_ITEM, ...SLASH_ITEMS] : SLASH_ITEMS
  const needle = query.trim().toLocaleLowerCase('en')
  if (needle.length === 0) return [...all]
  return all.filter((item) => item.label.toLocaleLowerCase('en').includes(needle) || item.id.includes(needle))
}
