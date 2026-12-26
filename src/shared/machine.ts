/** The shape of "This Mac" for the renderer; the fields are defined with the reader in src/domain/machine.ts. */
export type { MachineSession, MachineSnapshot, ProcessKind, SeenProcess } from '../domain/machine'

export interface StopBuildsResult {
  ok: boolean
  stopped: number
  simulatorsShutDown: boolean
  message: string | null
}
