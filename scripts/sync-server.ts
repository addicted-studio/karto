/**
 * Runs the Karto sync server. Put it behind a reverse proxy that terminates TLS.
 *   FLOW_SYNC_SERVER_KEY  required; whoever holds it may register a vault
 *   FLOW_SYNC_DATA        the SQLite file (default ./flow-sync.sqlite)
 *   FLOW_SYNC_PORT        default 8787
 *   FLOW_SYNC_HOST        default 127.0.0.1
 */
import { createSyncServer } from '../src/sync/server'
import { SqliteStore } from '../src/sync/store'

const serverKey = process.env.FLOW_SYNC_SERVER_KEY ?? ''
if (serverKey.length < 16) {
  console.error('Set FLOW_SYNC_SERVER_KEY to a secret of at least 16 characters.')
  process.exit(1)
}
const store = new SqliteStore(process.env.FLOW_SYNC_DATA ?? 'flow-sync.sqlite')
const port = Number(process.env.FLOW_SYNC_PORT ?? '8787')
const host = process.env.FLOW_SYNC_HOST ?? '127.0.0.1'
const server = createSyncServer({ store, serverKey })
server.listen(port, host, () => console.log(`Karto sync server on http://${host}:${port}`))
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => {
      store.close()
      process.exit(0)
    })
    server.closeAllConnections()
  })
}
