import { useSyncExternalStore } from 'react'

/** Blocks of the right column a person can put away in Settings; the choice stays on this Mac. */
export type SideBlock = 'mac' | 'agents'

const listeners = new Set<() => void>()
const chosen = new Map<SideBlock, boolean>()

export function sideBlockShown(block: SideBlock): boolean {
  const kept = chosen.get(block)
  if (kept !== undefined) return kept
  try {
    return window.localStorage.getItem(`flow.side-${block}`) !== 'off'
  } catch {
    return true
  }
}

export function setSideBlock(block: SideBlock, shown: boolean): void {
  chosen.set(block, shown)
  try {
    window.localStorage.setItem(`flow.side-${block}`, shown ? 'on' : 'off')
  } catch {
    // Holds for this run only.
  }
  for (const listener of listeners) listener()
}

export function useSideBlock(block: SideBlock): boolean {
  return useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, () => sideBlockShown(block))
}
