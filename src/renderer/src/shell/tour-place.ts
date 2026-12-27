export interface Box { left: number; top: number; width: number; height: number }

export const TOUR_CARD_WIDTH = 300
const GAP = 16
const EDGE = 12

/** The card stands beside the lit place, on the side with room, and never leaves the window. */
export function placeTourCard(box: Box, view: { width: number; height: number }, cardHeight: number): { left: number; top: number } {
  const right = box.left + box.width + GAP
  const left = box.left - GAP - TOUR_CARD_WIDTH
  const x = right + TOUR_CARD_WIDTH <= view.width - EDGE ? right : left
  return {
    left: Math.max(EDGE, Math.min(x, view.width - TOUR_CARD_WIDTH - EDGE)),
    top: Math.max(EDGE, Math.min(box.top, view.height - cardHeight - EDGE)),
  }
}
