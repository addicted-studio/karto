import { parseWikiTarget } from '../../../domain/wiki-link'

/** The clickable span every wiki link becomes; `data-target` carries the raw link for the editor's click handler. */
export function wikiElement(raw: string): HTMLElement {
  const span = document.createElement('span')
  span.className = 'note-wiki'
  span.dataset.target = raw
  span.textContent = parseWikiTarget(raw).label
  span.title = raw
  return span
}
