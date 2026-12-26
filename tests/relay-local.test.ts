import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHelper, createProject } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { indexDatabasePath, rebuildVaultIndex } from '../src/indexer/vault-index'
import { createConnection } from '../src/mcp/connections'
import { startMcpServer, type McpServerHandle } from '../src/mcp/server'
import { forwardToLocal } from '../src/mcp/relay-client'
import { applyConsentAnswer, handleRelay, pkceChallenge, sha256Hex, type MacLink } from '../src/relay/relay'
import { MemoryRelayStore } from '../src/relay/memory-store'
import type { RelayToMac } from '../src/relay/protocol'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []
const handles: McpServerHandle[] = []
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('a call from claude.ai, through the relay, run by Karto on the Mac', () => {
  it('runs under the relay’s own connection with the helper’s zone, as a local agent would', async () => {
    const root = mkdtempSync(join(tmpdir(), 'karto-relay-'))
    roots.push(root)
    const vault = join(root, 'vault')
    const support = join(root, 'support')
    writeVault(vault)
    const options = { vaultRoot: vault, supportDirectory: support }
    const project = createProject(options, { name: 'Social' })
    const helper = createHelper(options, {
      name: 'Cloud', role: 'Claude in the cloud', connection: 'claude', projectIds: [project.createdProjectId!], workingFolder: null,
      instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone: { folders: ['Notes'], mode: 'propose', meetings: false },
    })
    rebuildVaultIndex(indexDatabasePath(support, vault), vault)
    const connection = createConnection(support, { client: 'claude-web', helperId: helper.createdHelperId!, vaultId: readVaultId(vault)! })
    handles.push(await startMcpServer({ supportDirectory: support, vaultRoot: () => vault, port: 0 }))

    const store = new MemoryRelayStore()
    const sent: RelayToMac[] = []
    const mac: MacLink = { online: () => true, send: (message) => { sent.push(message) }, call: (body, version) => forwardToLocal(support, connection.id, body, version) }
    const go = (path: string, init: RequestInit = {}) => handleRelay(new Request(`https://relay.test${path}`, init), { store, mac })
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7'
    await go(`/r/${id}/register`, { method: 'POST', body: JSON.stringify({ secret_hash: await sha256Hex('s') }) })
    const client = await (await go(`/r/${id}/oauth/register`, { method: 'POST', body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json() as { client_id: string }
    const verifier = 'v'.repeat(50)
    await go(`/r/${id}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: await pkceChallenge(verifier), code_challenge_method: 'S256' })}`)
    const consent = sent.find((message) => message.type === 'consent')!
    await applyConsentAnswer(store, consent.id, true)
    const { redirect } = await (await go(`/r/${id}/oauth/wait?request=${consent.id}`)).json() as { redirect: string }
    const tokens = await (await go(`/r/${id}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(redirect).searchParams.get('code')!, client_id: client.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_verifier: verifier }).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } })).json() as { access_token: string }

    const rpc = (body: unknown) => go(`/r/${id}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify(body) })
    const init = await (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-ai', version: '1' } } })).json() as { result: { serverInfo: { name: string }; instructions: string } }
    expect(init.result.serverInfo.name).toBe('karto')
    expect(init.result.instructions).toContain('Cloud in Karto')
    const notified = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(notified.status).toBe(202)
    const ping = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'karto_ping', arguments: {} } })).json() as { result: { content: Array<{ text: string }> } }
    expect(JSON.parse(ping.result.content[0]!.text)).toMatchObject({ helper: 'Cloud', client: 'Claude on the web and phone', zone: { folders: ['Notes'] } })
    const outside = await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'vault_read', arguments: { path: 'Tasks/research-market.md' } } })).json() as { result: { isError: boolean; content: Array<{ text: string }> } }
    expect(outside.result.isError).toBe(true)
    expect(outside.result.content[0]!.text).toContain('outside this connection’s zone')
  })
})
