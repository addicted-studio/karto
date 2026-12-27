import { describe, expect, it } from 'vitest'
import { placeTourCard, TOUR_CARD_WIDTH } from '../src/renderer/src/shell/tour-place'

const view = { width: 1280, height: 800 }

describe('where the tour card stands', () => {
  it('stands to the right of a sidebar row', () => {
    expect(placeTourCard({ left: 8, top: 100, width: 236, height: 36 }, view, 150)).toEqual({ left: 260, top: 100 })
  })
  it('stands to the left of a block in the right column', () => {
    const at = placeTourCard({ left: 1010, top: 40, width: 250, height: 150 }, view, 150)
    expect(at.left + TOUR_CARD_WIDTH).toBeLessThan(1010)
  })
  it('stays inside a small window', () => {
    const at = placeTourCard({ left: 8, top: 780, width: 236, height: 36 }, view, 150)
    expect(at.top + 150).toBeLessThanOrEqual(800)
  })
})
