import { createContext, useContext, type ReactNode } from 'react'
import type { MutationResult, WorkspaceSnapshot } from '../../../shared/workspace'

export interface WorkspaceActions {
  snapshot: WorkspaceSnapshot | null
  busy: boolean
  run: (action: () => Promise<MutationResult>) => Promise<MutationResult | null>
  refresh: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceActions | null>(null)

export function WorkspaceProvider(props: { value: WorkspaceActions; children: ReactNode }) {
  return <WorkspaceContext.Provider value={props.value}>{props.children}</WorkspaceContext.Provider>
}

export function useWorkspaceActions(): WorkspaceActions {
  const value = useContext(WorkspaceContext)
  if (!value) {
    return {
      snapshot: null,
      busy: false,
      run: async () => null,
      refresh: async () => undefined,
    }
  }
  return value
}
