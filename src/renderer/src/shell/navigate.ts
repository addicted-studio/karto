/**
 * Going somewhere from deep inside a screen, without threading a callback through every layer: the screen
 * says where, and the app's shell, which owns the selection, goes there.
 */
import type { Selection } from './selection'

const EVENT = 'flow:navigate'

export function navigate(selection: Selection): void {
  window.dispatchEvent(new CustomEvent<Selection>(EVENT, { detail: selection }))
}

export function onNavigate(handler: (selection: Selection) => void): () => void {
  const listener = (event: Event): void => handler((event as CustomEvent<Selection>).detail)
  window.addEventListener(EVENT, listener)
  return () => window.removeEventListener(EVENT, listener)
}
