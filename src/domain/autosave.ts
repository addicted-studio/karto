export const AUTOSAVE_QUIET_MS = 700

export interface AutosaveClock {
  saved: string
  pending: string | null
  editedAt: number | null
}

export function autosaveOpen(text: string): AutosaveClock {
  return { saved: text, pending: null, editedAt: null }
}

export function autosaveEdit(clock: AutosaveClock, text: string, now: number): AutosaveClock {
  if (text === clock.saved) return { saved: clock.saved, pending: null, editedAt: null }
  return { saved: clock.saved, pending: text, editedAt: now }
}

export function autosaveDue(clock: AutosaveClock, now: number, quietMs = AUTOSAVE_QUIET_MS): string | null {
  if (clock.pending === null || clock.editedAt === null) return null
  if (now - clock.editedAt < quietMs) return null
  return clock.pending
}

export function autosaveFlush(clock: AutosaveClock): string | null {
  if (clock.pending === null || clock.pending === clock.saved) return null
  return clock.pending
}

export function autosaveCommitted(clock: AutosaveClock, text: string): AutosaveClock {
  if (clock.pending !== null && clock.pending !== text) {
    return { saved: text, pending: clock.pending, editedAt: clock.editedAt }
  }
  return { saved: text, pending: null, editedAt: null }
}
