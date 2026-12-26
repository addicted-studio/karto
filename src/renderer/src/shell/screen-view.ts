/**
 * What the screen in front wants back when its tab is opened again: the page and zoom of a PDF, the place on a
 * canvas. The shell puts the kept value in before the screen is drawn and takes the latest out before it is left.
 */
export interface ScreenView {
  kept: unknown
}

let current: ScreenView = { kept: undefined }

export function startScreenView(kept: unknown): void {
  current = { kept }
}

/** Held by a screen for as long as it is drawn: a late word from one already left goes nowhere. */
export function screenView(): ScreenView {
  return current
}

const SCROLLERS = '.board-scroll, .base-board-scroll, .base-table-wrap'

interface KeptView {
  screen?: unknown
  inner?: Array<[number, number]>
}

const mainElement = (): HTMLElement | null => document.querySelector<HTMLElement>('main[data-region="main"]')

export function readView(): { scroll: number; view: KeptView | undefined } {
  const main = mainElement()
  const inner = [...(main?.querySelectorAll<HTMLElement>(SCROLLERS) ?? [])].map((element): [number, number] => [element.scrollLeft, element.scrollTop])
  const moved = inner.some(([left, top]) => left > 0 || top > 0)
  const view: KeptView = { ...(current.kept === undefined ? {} : { screen: current.kept }), ...(moved ? { inner } : {}) }
  return { scroll: main?.scrollTop ?? 0, view: Object.keys(view).length > 0 ? view : undefined }
}

export function startView(view: unknown): void {
  startScreenView((view as KeptView | undefined)?.screen)
}

/**
 * Puts the scroll back once the screen has grown tall enough for it: a note is read and drawn after the tab comes
 * to the front. Stops at the first touch of the person, who knows better where to be.
 */
export function restoreView(scroll: number, view: unknown): () => void {
  const main = mainElement()
  if (!main) return () => undefined
  const inner = (view as KeptView | undefined)?.inner ?? []
  main.scrollTop = scroll
  if (scroll === 0 && inner.length === 0) return () => undefined
  let frame = 0
  let steady = 0
  const until = performance.now() + 3000
  const stop = (): void => {
    cancelAnimationFrame(frame)
    for (const type of ['wheel', 'mousedown', 'keydown'] as const) window.removeEventListener(type, stop, true)
  }
  const step = (): void => {
    let there = true
    if (Math.abs(main.scrollTop - scroll) > 1) {
      main.scrollTop = scroll
      there = Math.abs(main.scrollTop - scroll) <= 1
    }
    const elements = [...main.querySelectorAll<HTMLElement>(SCROLLERS)]
    inner.forEach(([left, top], index) => {
      const element = elements[index]
      if (!element) { there = false; return }
      element.scrollLeft = left
      element.scrollTop = top
    })
    steady = there ? steady + 1 : 0
    if (steady > 20 || performance.now() > until) stop()
    else frame = requestAnimationFrame(step)
  }
  for (const type of ['wheel', 'mousedown', 'keydown'] as const) window.addEventListener(type, stop, true)
  frame = requestAnimationFrame(step)
  return stop
}
