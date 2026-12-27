import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { sideBlockShown } from './side-blocks'
import { placeTourCard, TOUR_CARD_WIDTH, type Box } from './tour-place'

const STOPS: Array<{ target: string; title: string; text: string }> = [
  { target: '[data-testid="nav-home"]', title: 'Home', text: "Your tasks for the day and the day's note. Type a thought or a task in the box at the top" },
  { target: '[data-testid="nav-all-tasks"]', title: 'Tasks', text: 'All your tasks in one place. What your agents finish waits here for your review' },
  { target: '[data-testid="nav-graph"]', title: 'Universe', text: 'A map of your notes and the links between them' },
  { target: '[data-tour="projects"]', title: 'Projects', text: 'A project keeps its tasks, notes and decisions together. Start one with +' },
  { target: '[data-tour="notes"]', title: 'Other notes', text: 'Notes outside your projects. Each one is a file in your Karto folder' },
  { target: '[data-testid="pocket"]', title: 'Pocket', text: 'Keep files here that you need at hand. Drag them out into any app' },
  { target: '[data-testid="machine"]', title: 'This Mac', text: 'How busy your Mac is and how much disk is free. Hide it in Settings' },
]

const SEEN = 'flow.tour-seen'

export function tourSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN) === '1'
  } catch {
    return true
  }
}

function boxOf(target: string): Box | null {
  const rect = document.querySelector(target)?.getBoundingClientRect()
  return rect && rect.width > 0 && rect.height > 0 ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
}

/** A walk over the window: one place at a time, lit, with a line on what it is for. */
export function Tour(props: { onClose: () => void }) {
  // This Mac draws itself a moment after the window opens, so only the person's choice leaves it out.
  const [stops] = useState(() => STOPS.filter((stop) => stop.title !== 'This Mac' || sideBlockShown('mac')))
  const [index, setIndex] = useState(0)
  const [box, setBox] = useState<Box | null>(null)
  const card = useRef<HTMLDivElement | null>(null)
  const next = useRef<HTMLButtonElement | null>(null)
  const [height, setHeight] = useState(150)
  const stop = stops[index]
  const last = index === stops.length - 1

  const close = (): void => {
    try {
      window.localStorage.setItem(SEEN, '1')
    } catch {
      // It may come up once more.
    }
    props.onClose()
  }
  const go = (by: number): void => {
    if (by > 0 && last) close()
    else setIndex((at) => Math.max(0, Math.min(stops.length - 1, at + by)))
  }

  useEffect(() => {
    const root = document.getElementById('root')
    const before = document.activeElement
    if (root) root.inert = true
    return () => {
      if (root) root.inert = false
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])
  useLayoutEffect(() => {
    if (!stop) return
    document.querySelector(stop.target)?.scrollIntoView({ block: 'nearest' })
    const measure = (): void => setBox((now) => {
      const at = boxOf(stop.target)
      return now && at && now.left === at.left && now.top === at.top && now.width === at.width && now.height === at.height ? now : at
    })
    measure()
    if (card.current) setHeight(card.current.offsetHeight)
    next.current?.focus()
    // Blocks above can still load and push the place down.
    const timer = setInterval(measure, 250)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(timer)
      window.removeEventListener('resize', measure)
    }
  }, [stop])

  if (!stop) return null
  const at = box ? placeTourCard(box, { width: window.innerWidth, height: window.innerHeight }, height) : { left: (window.innerWidth - TOUR_CARD_WIDTH) / 2, top: window.innerHeight / 3 }
  return createPortal(
    <div
      className="tour"
      data-testid="tour"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close()
        else if (event.key === 'ArrowRight') go(1)
        else if (event.key === 'ArrowLeft') go(-1)
        else return
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <div className="tour-light" style={box ? { left: box.left - 7, top: box.top - 5, width: box.width + 14, height: box.height + 10 } : { left: 0, top: 0, width: 0, height: 0 }} />
      <div ref={card} className="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text" data-testid="tour-card" style={{ ...at, width: TOUR_CARD_WIDTH }}>
        <h2 id="tour-title">{stop.title}</h2>
        <p id="tour-text">{stop.text}</p>
        <div className="tour-foot">
          <span className="tour-count">{index + 1} of {stops.length}</span>
          {last ? null : <button type="button" className="text-button" data-testid="tour-skip" onClick={close}>Skip</button>}
          <button ref={next} type="button" className="button-primary" data-testid="tour-next" onClick={() => go(1)}>{last ? 'Done' : 'Next'}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
