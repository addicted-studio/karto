import { subscribe, type AsyncSubscription, type Event } from '@parcel/watcher'

export interface WatchedChange {
  type: Event['type']
  path: string
}

export async function watchDirectory(
  directory: string,
  onEvents: (events: WatchedChange[]) => void,
  onError?: (error: Error) => void,
): Promise<AsyncSubscription> {
  return subscribe(directory, (error, events) => {
    if (error) {
      onError?.(error)
      return
    }
    onEvents(events.map((event) => ({ type: event.type, path: event.path })))
  })
}
