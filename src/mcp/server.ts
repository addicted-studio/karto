import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { readVaultId } from '../domain/flow-store'
import { loadWorkspace } from '../domain/workspace'
import { FLOW_VERSION } from '../shared/version'
import { findConnection, updateConnection } from './connections'
import { logSessionEnd, parseSessionEnd } from './session-log'
import { flowTools, hasRules, runTool, serverInstructions, toolDescription, type ToolContext } from './tools'

/**
 * Karto's MCP server for agents that come to Karto: Streamable HTTP on 127.0.0.1 only, stateless, JSON
 * responses. Every request needs the bearer token, a Host of this address, no browser Origin, and a
 * known connection id. Zones are checked in the tools, here in Karto, never in the client.
 */

export const DEFAULT_MCP_PORT = 47_320
const MAX_BODY_BYTES = 4 * 1024 * 1024

export interface McpEndpoint {
  port: number
  token: string
  file: string
}

export interface McpServerHandle {
  endpoint: McpEndpoint
  close: () => Promise<void>
}

export interface McpServerOptions {
  supportDirectory: string
  /** The vault open in Karto right now, or null. Read on every request, so switching vaults takes effect at once. */
  vaultRoot: () => string | null
  /** A connection made its first real call, or called again. The Agents screen refreshes from this. */
  onActivity?: (connectionId: string) => void
  port?: number
}

/** The bridge in each client's config reads "<port> <token>" from this file, so a new port after a restart needs no new config. */
export function endpointFile(supportDirectory: string): string {
  return join(supportDirectory, 'mcp-endpoint')
}

export function readEndpoint(file: string): { port: number; token: string } | null {
  if (!existsSync(file)) return null
  try {
    const [port, token] = readFileSync(file, 'utf8').trim().split(/\s+/)
    const number = Number(port)
    if (!Number.isInteger(number) || number <= 0 || number > 65_535 || !token || !/^[a-f0-9]{64}$/.test(token)) return null
    return { port: number, token }
  } catch {
    return null
  }
}

function writeEndpoint(file: string, port: number, token: string): void {
  writeFileSync(file, `${port} ${token}\n`, { mode: 0o600 })
  chmodSync(file, 0o600)
}

export async function startMcpServer(options: McpServerOptions): Promise<McpServerHandle> {
  mkdirSync(options.supportDirectory, { recursive: true })
  const file = endpointFile(options.supportDirectory)
  const saved = readEndpoint(file)
  // The token stays the same across launches, so a client config written once keeps working.
  const token = saved?.token ?? randomBytes(32).toString('hex')
  const preferred = options.port ?? saved?.port ?? DEFAULT_MCP_PORT
  let port = 0
  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (!response.headersSent) reply(response, 500, rpcError(null, -32603, error instanceof Error ? error.message : 'Karto could not answer.'))
    })
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/mcp' && url.pathname !== '/hook') return reply(response, 404, rpcError(null, -32601, 'Not found.'))
    if (request.method !== 'POST') return reply(response, 405, rpcError(null, -32601, 'Karto answers POST only.'), { Allow: 'POST' })
    // Browsers send Origin; local MCP clients do not. A page must never reach the vault.
    if (request.headers.origin !== undefined) return reply(response, 403, rpcError(null, -32600, 'Requests from web pages are refused.'))
    const host = request.headers.host ?? ''
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return reply(response, 403, rpcError(null, -32600, 'Wrong host.'))
    const body = await readBody(request)
    if (body === null) return reply(response, 413, rpcError(null, -32600, 'The request is too large.'))
    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      return reply(response, 400, rpcError(null, -32700, 'The request is not JSON.'))
    }
    // Errors carry the request's id, so the client can match them to what it asked.
    const requestId = isRecord(parsed) && (typeof parsed.id === 'string' || typeof parsed.id === 'number') ? parsed.id : null
    if (!tokenMatches(request.headers.authorization, token)) return reply(response, 401, rpcError(requestId, -32001, 'Missing or wrong Karto token. Connect the client again from Karto’s Agents screen.'))
    const connectionId = String(request.headers['x-karto-connection'] ?? request.headers['x-flow-connection'] ?? url.searchParams.get('connection') ?? '')
    const connection = connectionId ? findConnection(options.supportDirectory, connectionId) : null
    if (!connection) return reply(response, 403, rpcError(requestId, -32001, 'This connection is not in Karto any more. Connect the client again from Karto’s Agents screen.'))
    const vaultRoot = options.vaultRoot()
    const vaultId = vaultRoot ? readVaultId(vaultRoot) : null
    if (!vaultRoot || !vaultId) return reply(response, 200, rpcError(requestId, -32000, 'Karto has no folder open. Open the vault in Karto and try again.'))
    if (vaultId !== connection.vaultId) return reply(response, 200, rpcError(requestId, -32000, 'This connection belongs to another vault. Open that vault in Karto.'))
    const helper = loadWorkspace({ vaultRoot, supportDirectory: options.supportDirectory }).helpers.find((item) => item.id === connection.helperId)
    if (!helper) return reply(response, 200, rpcError(requestId, -32000, 'The agent for this connection was removed. Choose another in Karto’s Agents screen.'))

    const context: ToolContext = { vaultRoot, supportDirectory: options.supportDirectory, vaultId, connection, helper }
    if (url.pathname === '/hook') {
      // The client's session-end hook. Not MCP: a plain JSON event in, a plain answer out.
      const event = parseSessionEnd(parsed)
      if (!event) return reply(response, 400, { ok: false, message: 'The hook event is not an object.' })
      if (event.event !== null && event.event !== 'SessionEnd') return reply(response, 200, { ok: true, accepted: false })
      // The client gives the hook a second or two. Answer first; the journal lines are written right after.
      reply(response, 200, { ok: true, accepted: true })
      logSessionEnd(context, event)
      options.onActivity?.(connection.id)
      return
    }
    const mcp = new McpServer({ name: 'karto', title: 'Karto', version: FLOW_VERSION }, { instructions: serverInstructions(context) })
    const rules = hasRules(context)
    for (const tool of flowTools()) {
      mcp.registerTool(tool.name, { title: tool.title, description: toolDescription(tool, rules), inputSchema: tool.inputSchema, annotations: tool.annotations }, (args: Record<string, unknown>) => runTool(tool, context, args ?? {}))
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.on('close', () => {
      void transport.close()
      void mcp.close()
    })
    await mcp.connect(transport)
    await transport.handleRequest(request, response, parsed)

    // A tool call is a real use of the connection. Writing the config alone never marks it verified.
    const calledTool = isRecord(parsed) && parsed.method === 'tools/call'
    const stamp = new Date().toISOString()
    updateConnection(options.supportDirectory, connection.id, calledTool && !connection.verifiedAt ? { lastCallAt: stamp, verifiedAt: stamp } : { lastCallAt: stamp })
    options.onActivity?.(connection.id)
  }

  port = await listen(server, preferred)
  writeEndpoint(file, port, token)
  return {
    endpoint: { port, token, file },
    close: () => new Promise((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

function listen(server: Server, preferred: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EADDRINUSE' && preferred !== 0) {
        // Another app holds the usual port. The bridge reads the new one from the endpoint file.
        server.listen(0, '127.0.0.1')
        return
      }
      reject(error)
    }
    server.on('error', onError)
    server.once('listening', () => {
      server.off('error', onError)
      resolve((server.address() as AddressInfo).port)
    })
    server.listen(preferred, '127.0.0.1')
  })
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false
  const given = Buffer.from(header.slice('Bearer '.length).trim())
  const expected = Buffer.from(token)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        request.destroy()
        resolve(null)
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function reply(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
