export const WATCH_REBUILD_AT = 200

export function watchIndexPlan(pathCount: number): 'update' | 'sync' {
  if (pathCount >= WATCH_REBUILD_AT) return 'sync'
  return 'update'
}
