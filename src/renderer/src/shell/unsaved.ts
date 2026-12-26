/**
 * Words not written to their file yet. Whoever holds a draft (a note, a task, a canvas) says so here, and whoever
 * is about to take that screen away asks for it to be written first, and stays when it could not be.
 */
export interface DraftHolder {
  /** Is there anything that would be lost if the screen went away now? */
  dirty: () => boolean
  /** Writes it. Whether that worked is what `dirty` says after. */
  flush: () => Promise<void>
  /** Lets go of it, only when the person said so. */
  discard: () => void
  /** The file is now at another path: what is typed from here on goes there. */
  moved?: (mapped: (path: string) => string) => void
}

const holders = new Set<DraftHolder>()

export function holdDraft(holder: DraftHolder): () => void {
  holders.add(holder)
  return () => { holders.delete(holder) }
}

export function everythingWritten(): boolean {
  for (const holder of holders) if (holder.dirty()) return false
  return true
}

/** A title, a cell or a card still being typed in is taken as finished, as when clicking elsewhere. */
function leaveField(): void {
  const field = document.activeElement
  if (field instanceof HTMLElement && (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.closest('[data-region="main"], [data-testid="task-peek"]')) field.blur()
}

/** Writes every draft. True when nothing is left unwritten, also of what was typed while writing. */
export async function writeEverything(): Promise<boolean> {
  leaveField()
  for (let round = 0; round < 10; round += 1) {
    if (everythingWritten()) return true
    await Promise.all([...holders].filter((holder) => holder.dirty()).map((holder) => holder.flush().catch(() => undefined)))
  }
  return everythingWritten()
}

export function discardEverything(): void {
  for (const holder of holders) holder.discard()
}

export function followMove(mapped: (path: string) => string): void {
  for (const holder of holders) holder.moved?.(mapped)
}

// Main asks for this before a window closes.
;(window as Window & { __flowFlushNote?: () => Promise<void> }).__flowFlushNote = () => writeEverything().then(() => undefined)
