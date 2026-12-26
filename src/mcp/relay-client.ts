/**
 * Karto's side of the relay: one WebSocket from this Mac to the relay, kept open while Karto runs. A call that
 * comes down it is handed to Karto's own MCP server on 127.0.0.1, under the relay's connection, so zones,
 * Review, .kartoignore and the journals apply exactly as for a local agent; the answer goes back up. A sign-in
 * that comes down it waits for the person to allow its code in Karto.
 */
import { endpointFile, readEndpoint } from './server'
import { parseRelayMessage, type MacToRelay } from '../relay/protocol'

export interface RelayConsentView {
  id: string
  code: string
  client: string
  at: string
}

export interface RelayClientOptions {
  server: string
  relayId: string
  secret: string
  supportDirectory: string
  /** The connection id the relay's calls run under. */
  connectionId: () => string | null
  onConsent: (consent: RelayConsentView) => void
  onState: () => void
}

const PING_MS = 25_000
const MAX_BACKOFF_MS = 60_000

export class RelayClient {
  private socket: WebSocket | null = null
  private stopped = false
  private backoff = 1_000
  private ping: NodeJS.Timeout | null = null
  private retry: NodeJS.Timeout | null = null
  online = false
  lastError: string | null = null
  lastCallAt: string | null = null

  constructor(private readonly options: RelayClientOptions) {}

  start(): void {
    this.stopped = false
    this.open()
  }

  stop(): void {
    this.stopped = true
    if (this.ping) clearInterval(this.ping)
    if (this.retry) clearTimeout(this.retry)
    this.ping = null
    this.retry = null
    try {
      this.socket?.close(1000, 'off')
    } catch {
      // Already closed.
    }
    this.socket = null
    this.online = false
    this.options.onState()
  }

  send(message: MacToRelay): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false
    this.socket.send(JSON.stringify(message))
    return true
  }

  private open(): void {
    if (this.stopped) return
    const url = `${this.options.server.replace(/^http/, 'ws')}/r/${this.options.relayId}/socket`
    // Node's WebSocket takes request headers; this never runs in a browser.
    const Socket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket
    let socket: WebSocket
    try {
      socket = new Socket(url, { headers: { authorization: `Bearer ${this.options.secret}` } })
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : 'The relay could not be reached'
      this.later()
      return
    }
    this.socket = socket
    socket.addEventListener('open', () => {
      this.online = true
      this.lastError = null
      this.backoff = 1_000
      if (this.ping) clearInterval(this.ping)
      this.ping = setInterval(() => {
        try {
          socket.send('ping')
        } catch {
          // The close handler reconnects.
        }
      }, PING_MS)
      this.options.onState()
    })
    socket.addEventListener('message', (event) => {
      const text = typeof event.data === 'string' ? event.data : ''
      if (text === 'pong') return
      const message = parseRelayMessage(text)
      if (!message) return
      if (message.type === 'consent') this.options.onConsent({ id: message.id, code: message.code, client: message.client, at: message.at })
      if (message.type === 'rpc') void this.run(message.id, message.body, message.protocolVersion)
    })
    socket.addEventListener('close', () => {
      if (this.socket === socket) this.socket = null
      this.online = false
      if (this.ping) clearInterval(this.ping)
      this.ping = null
      this.options.onState()
      this.later()
    })
    socket.addEventListener('error', () => {
      this.lastError = 'The relay could not be reached'
    })
  }

  private later(): void {
    if (this.stopped || this.retry) return
    const wait = this.backoff
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS)
    this.retry = setTimeout(() => {
      this.retry = null
      this.open()
    }, wait)
  }

  /** One call, run by Karto's own MCP server as if a local agent had made it. */
  private async run(id: string, body: unknown, protocolVersion: string | null): Promise<void> {
    const answer = await forwardToLocal(this.options.supportDirectory, this.options.connectionId(), body, protocolVersion)
    this.lastCallAt = new Date().toISOString()
    this.send({ type: 'rpc-result', id, ...answer })
    this.options.onState()
  }
}

export async function forwardToLocal(supportDirectory: string, connectionId: string | null, body: unknown, protocolVersion: string | null): Promise<{ status: number; body: string }> {
  const requestId = typeof body === 'object' && body !== null && 'id' in body ? (body as { id: unknown }).id : null
  const failure = (message: string) => ({ status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: requestId ?? null, error: { code: -32000, message } }) })
  const endpoint = readEndpoint(endpointFile(supportDirectory))
  if (!endpoint) return failure('Karto’s MCP server is not running on the Mac. Restart Karto.')
  if (!connectionId) return failure('Claude on the web is turned off in Karto.')
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${endpoint.token}`,
    'x-karto-connection': connectionId,
  }
  if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion
  try {
    const response = await fetch(`http://127.0.0.1:${endpoint.port}/mcp`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(50_000) })
    return { status: response.status, body: await response.text() }
  } catch (error) {
    return failure(error instanceof Error ? `Karto could not run that: ${error.message}` : 'Karto could not run that.')
  }
}
