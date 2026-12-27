/** The shape of "This Mac" for the renderer; the fields are defined with the reader in src/domain/machine.ts. */
export type { MachineSession, MachineSnapshot, ProcessKind, SeenProcess } from '../domain/machine'

export interface StopBuildsResult {
  ok: boolean
  stopped: number
  simulatorsShutDown: boolean
  message: string | null
}

import type { MachineSnapshot } from '../domain/machine'

/** How much of the disk the person wants free, in percent; 0 turns the wish off. */
export const KEEP_FREE_CHOICES = [0, 5, 10, 15, 20, 30] as const
export const KEEP_FREE_DEFAULT = 10

export type MachineView = MachineSnapshot & { keepFree: number }
