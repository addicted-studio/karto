import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, describe, expect, it } from 'vitest'
import { createHelper, createProject } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { indexDatabasePath, rebuildVaultIndex } from '../src/indexer/vault-index'
import { createConnection } from '../src/mcp/connections'
import { bridgeCommand } from '../src/mcp/bridge'
import { endpointFile, startMcpServer, type McpServerHandle } from '../src/mcp/server'
import { contentPlanFiles } from '../src/domain/content-plan'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []
const handles: McpServerHandle[] = []
const clients: Client[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined)
  for (const handle of handles.splice(0)) await handle.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean }
  const text = result.content[0]?.text ?? ''
  return { error: result.isError === true, text, json: result.isError ? null : JSON.parse(text) as Record<string, any> }
}

describe('a content plan through MCP: pages with properties, read as a view', () => {
  it('reads the board and the calendar as the user sees them and changes a post’s properties without its text', async () => {
    const root = mkdtempSync(join(tmpdir(), 'karto-plan-'))
    roots.push(root)
    const vault = join(root, 'vault')
    const support = join(root, 'support')
    writeVault(vault)
    const plan = contentPlanFiles('Notes', 'Content plan')
    mkdirSync(join(vault, plan.folder), { recursive: true })
    writeFileSync(join(vault, plan.basePath), plan.baseText)
    writeFileSync(join(vault, plan.folder, 'December.md'), '---\nstatus: draft\ndate: 2026-12-17\nplatforms: [ig, rn]\n---\n# December\n\n## Instagram\nText.\n')
    writeFileSync(join(vault, plan.folder, 'Market.md'), '---\nstatus: idea\n---\n# Market\n')
    const options = { vaultRoot: vault, supportDirectory: support }
    const project = createProject(options, { name: 'Social' })
    const helper = createHelper(options, {
      name: 'Planner', role: 'Editor', connection: 'claude', projectIds: [project.createdProjectId!], workingFolder: null,
      instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone: { folders: ['Notes'], mode: 'propose', meetings: false },
    })
    const vaultId = readVaultId(vault)!
    rebuildVaultIndex(indexDatabasePath(support, vault), vault)
    const connection = createConnection(support, { client: 'claude-code', helperId: helper.createdHelperId!, vaultId })
    const handle = await startMcpServer({ supportDirectory: support, vaultRoot: () => vault, port: 0 })
    handles.push(handle)
    const command = bridgeCommand(connection.id, endpointFile(support))
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: command.command, args: command.args }))
    clients.push(client)

    const board = await call(client, 'base_query', { path: plan.basePath })
    expect(board.json).toMatchObject({ view: { name: 'Plan', type: 'board', group_by: 'status' }, folder: 'Notes/Content plan', total: 2 })
    expect(board.json!.view.columns).toEqual(['idea', 'planned', 'draft', 'approved', 'posted'])
    expect(board.json!.pages.find((page: any) => page.name === 'December')).toMatchObject({ column: 'draft', properties: { platforms: ['ig', 'rn'] } })
    const calendar = await call(client, 'base_query', { path: plan.basePath, view: 'calendar' })
    expect(calendar.json!.pages.find((page: any) => page.name === 'December').day).toBe('2026-12-17')
    expect((await call(client, 'base_query', { path: plan.basePath, view: 'Nope' })).text).toContain('Plan, Calendar, Ideas, All')

    const page = join(vault, plan.folder, 'December.md')
    const set = await call(client, 'page_set_properties', { path: `${plan.folder}/December.md`, properties: { status: 'approved', platforms: ['ig', 'rn', 'x'], format: 'video' }, reason: 'Ready to go' })
    expect(set.json!.status).toContain('written')
    const text = readFileSync(page, 'utf8')
    expect(text).toContain('status: approved')
    expect(text).toMatch(/platforms: \[ ?ig, rn, x ?\]/)
    expect(text).toContain('format: video')
    expect(text).toContain('## Instagram\nText.\n')
    expect((await call(client, 'page_set_properties', { path: `${plan.folder}/December.md`, properties: { status: 'approved' }, reason: 'r' })).text).toContain('already have')
    expect((await call(client, 'page_set_properties', { path: `${plan.folder}/December.md`, properties: { status: 'x' }, base_hash: 'old', reason: 'r' })).text).toContain('changed since you read it')
    expect((await call(client, 'page_set_properties', { path: 'Tasks/research-market.md', properties: { status: 'x' }, reason: 'r' })).error).toBe(true)
  })
})
