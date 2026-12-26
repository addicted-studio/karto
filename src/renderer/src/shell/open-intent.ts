/**
 * ⌘-click and a middle click open what they are on in a tab behind. Every way to a screen ends in the shell, so
 * the click itself is noted here once and the shell asks, instead of each list and link passing it along.
 */
const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

let behind = false

/** Did the click being handled now ask for a tab of its own? Asked before the first `await`. */
export function opensBehind(): boolean {
  return behind
}

/** Runs `open` as the click meant it, when the answer came only after waiting for something. */
export function asClicked(wasBehind: boolean, open: () => void): void {
  const before = behind
  behind = wasBehind
  try {
    open()
  } finally {
    behind = before
  }
}

/** What a middle click opens: rows, links and crumbs that lead to a screen, never a button that does something. */
const DOORS = [
  '.tree-button', '.nav-button', '.recent-button', '.page-crumb button', '.crumb-link', '.page-kid', '.backlink-title',
  '.note-file', '.base-open', '.base-link', '.base-card', '.note-wiki', '.note-link', '.note-page a[href]', '.task-row', '.today-title', '.waiting-text', '.task-card',
].join(', ')

export function watchOpenIntent(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const note = (value: boolean): void => {
    behind = value
    if (timer !== null) clearTimeout(timer)
    timer = value ? setTimeout(() => { behind = false }, 0) : null
  }
  const onPress = (event: MouseEvent): void => note(event.button === 0 && (isMac ? event.metaKey : event.ctrlKey))
  const onMiddle = (event: MouseEvent): void => {
    if (event.button !== 1) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('a[href]')) event.preventDefault()
    const door = target?.closest<HTMLElement>(DOORS)
    if (!door || door.closest('[data-tab-id]')) return
    event.preventDefault()
    const press = { bubbles: true, cancelable: true, button: 0, metaKey: isMac, ctrlKey: !isMac, clientX: event.clientX, clientY: event.clientY }
    // Links in the text answer to the press, everything else to the click.
    if (door.matches('.note-wiki, .note-link')) target!.dispatchEvent(new MouseEvent('mousedown', press))
    else target!.dispatchEvent(new MouseEvent('click', press))
  }
  window.addEventListener('mousedown', onPress, true)
  window.addEventListener('click', onPress, true)
  window.addEventListener('dblclick', onPress, true)
  window.addEventListener('auxclick', onMiddle, true)
  return () => {
    window.removeEventListener('mousedown', onPress, true)
    window.removeEventListener('click', onPress, true)
    window.removeEventListener('dblclick', onPress, true)
    window.removeEventListener('auxclick', onMiddle, true)
  }
}
