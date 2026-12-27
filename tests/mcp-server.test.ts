import { writeKeepFree } from '../src/storage/settings'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterEach, describe, expect, it } from 'vitest'
import { authorsOf, blobId } from '../src/domain/authors'
import { setProjectRight } from '../src/storage/project-rights'
import { createHelper, createProject, loadWorkspace, updateTask } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { indexDatabasePath, rebuildVaultIndex } from '../src/indexer/vault-index'
import { acceptProposal } from '../src/agents/run-loop'
import { openRunStore, runsDatabasePath } from '../src/runs/database'
import { createConnection, findConnection } from '../src/mcp/connections'
import { bridgeCommand } from '../src/mcp/bridge'
import { hookGroup } from '../src/mcp/hooks'
import { journalPath } from '../src/mcp/tools'
import { endpointFile, startMcpServer, type McpServerHandle } from '../src/mcp/server'
import type { HelperZone } from '../src/shared/helpers'
import { TASK_ID, writeVault } from './support/fixture-vault'
import { writeDaisyLibrary } from './support/daisy-fixture'
import { addLink, meetingsSnapshot } from '../src/sources/meetings'
import { addItem, addPocket, emptyPockets, setPocketAgents, writePockets } from '../src/domain/pocket'

const roots: string[] = []
const handles: McpServerHandle[] = []
const clients: Client[] = []

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined)
  for (const handle of handles.splice(0)) await handle.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface Setup { vault: string; support: string; vaultId: string; helperId: string; projectId: string; connectionId: string; handle: McpServerHandle }

async function setup(zone: HelperZone): Promise<Setup> {
  const root = mkdtempSync(join(tmpdir(), 'flow-mcp-'))
  roots.push(root)
  const vault = join(root, 'vault')
  const support = join(root, 'support')
  writeVault(vault)
  mkdirSync(join(vault, 'Notes', 'private'), { recursive: true })
  writeFileSync(join(vault, 'Notes', 'private', 'keys.md'), 'market secret key\n')
  writeFileSync(join(vault, '.kartoignore'), 'Notes/private/\n')
  const options = { vaultRoot: vault, supportDirectory: support }
  const project = createProject(options, { name: 'Acme' })
  if (!project.ok || !project.createdProjectId) throw new Error(project.message ?? 'project')
  const helper = createHelper(options, {
    name: 'Ledger', role: 'Chronicler', connection: 'claude', projectIds: [project.createdProjectId], workingFolder: null,
    instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone,
  })
  if (!helper.ok || !helper.createdHelperId) throw new Error(helper.message ?? 'helper')
  const vaultId = readVaultId(vault)!
  rebuildVaultIndex(indexDatabasePath(support, vault), vault)
  const connection = createConnection(support, { client: 'claude-code', helperId: helper.createdHelperId, vaultId })
  const handle = await startMcpServer({ supportDirectory: support, vaultRoot: () => vault, port: 0 })
  handles.push(handle)
  return { vault, support, vaultId, helperId: helper.createdHelperId, projectId: project.createdProjectId, connectionId: connection.id, handle }
}

/** A real MCP client over the real shell bridge, as Claude or Codex would run it. */
async function connect(s: Pick<Setup, 'support' | 'connectionId'>): Promise<Client> {
  const command = bridgeCommand(s.connectionId, endpointFile(s.support))
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  await client.connect(new StdioClientTransport({ command: command.command, args: command.args }))
  clients.push(client)
  return client
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args }) as { content: Array<{ text: string }>; isError?: boolean }
  const text = result.content[0]?.text ?? ''
  return { error: result.isError === true, text, json: result.isError ? null : JSON.parse(text) as Record<string, any> }
}

function post(s: Setup, init: { token?: string; connection?: string; host?: string; origin?: string }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  if (init.token !== undefined) headers.Authorization = `Bearer ${init.token}`
  if (init.connection !== undefined) headers['X-Karto-Connection'] = init.connection
  if (init.origin !== undefined) headers.Origin = init.origin
  if (init.host !== undefined) headers.Host = init.host
  return fetch(`http://127.0.0.1:${s.handle.endpoint.port}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }) })
}

describe('Karto MCP server through the stdio bridge', () => {
  it('reads only inside the zone, hides .kartoignore, and marks the connection verified on the first call', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const client = await connect(s)
    expect(client.getInstructions()).toContain('Ledger in Karto')
    const tools = await client.listTools()
    expect(tools.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['karto_ping', 'vault_search', 'vault_read', 'propose_change', 'propose_note', 'append_project_log', 'task_update_status', 'attach_result']))
    expect(tools.tools.some((tool) => /delete|remove/i.test(tool.name))).toBe(false)
    expect(tools.tools.find((tool) => tool.name === 'vault_read')?.annotations?.readOnlyHint).toBe(true)
    expect(tools.tools.find((tool) => tool.name === 'propose_change')?.annotations?.destructiveHint).toBe(false)
    expect(findConnection(s.support, s.connectionId)?.verifiedAt).toBeNull()

    const ping = await call(client, 'karto_ping')
    expect(ping.json).toMatchObject({ helper: 'Ledger', client: 'Claude Code', zone: { folders: ['Notes'], projects: ['Acme'], mode: 'propose', meetings: false } })
    expect(findConnection(s.support, s.connectionId)?.verifiedAt).not.toBeNull()

    // The disk is the Mac's, not the zone's: how much is free against what the user asked for in This Mac.
    const disk = await call(client, 'disk_space')
    expect(disk.json).toMatchObject({ keep_free_percent: 10 })
    expect(disk.json?.to_clear_gb).toBe(Math.max(0, disk.json?.to_clear_gb))
    expect(disk.json?.free_gb).toBeLessThanOrEqual(disk.json?.total_gb)
    writeKeepFree(s.support, 0)
    expect((await call(client, 'disk_space')).json).toMatchObject({ keep_free_percent: 0, to_clear_gb: 0 })

    const read = await call(client, 'vault_read', { path: 'Notes/plain.md' })
    expect(read.json?.text).toContain('A plain note.')
    const outside = await call(client, 'vault_read', { path: 'Tasks/research-market.md' })
    expect(outside.error).toBe(true)
    expect(outside.text).toContain('outside this connection’s zone')
    const hidden = await call(client, 'vault_read', { path: 'Notes/private/keys.md' })
    expect(hidden.text).toContain('.kartoignore')
    const escape = await call(client, 'vault_read', { path: 'Notes/../Tasks/research-market.md' })
    expect(escape.error).toBe(true)

    const found = await call(client, 'vault_search', { query: 'market' })
    const paths = (found.json?.results as Array<{ path: string }>).map((hit) => hit.path)
    expect(paths.every((path) => path.startsWith('Notes/'))).toBe(true)
    expect(paths).not.toContain('Notes/private/keys.md')
    expect(paths).not.toContain('Tasks/research-market.md')

    const store = openRunStore(runsDatabasePath(s.support, s.vaultId))
    const actions = store.listAgentActions()
    store.close()
    expect(actions.find((action) => action.target === 'Notes/private/keys.md')).toMatchObject({ tool: 'vault_read', outcome: 'refused' })
    expect(actions.find((action) => action.tool === 'karto_ping')).toMatchObject({ outcome: 'ok', helperId: s.helperId })
  })

  it('puts a change in Review where the project asks, never writes it itself there, and shows a conflict instead of overwriting', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const asking = createProject({ vaultRoot: s.vault, supportDirectory: s.support }, { name: 'Notes' })
    setProjectRight(s.support, s.vaultId, asking.createdProjectId!, 'suggest')
    const client = await connect(s)
    const before = readFileSync(join(s.vault, 'Notes', 'plain.md'), 'utf8')
    const read = await call(client, 'vault_read', { path: 'Notes/plain.md' })
    const stale = await call(client, 'propose_change', { path: 'Notes/plain.md', base_hash: 'nope', content: 'x', reason: 'r' })
    expect(stale.text).toContain('changed since you read it')
    const proposed = await call(client, 'propose_change', { path: 'Notes/plain.md', base_hash: read.json!.base_hash, content: `${read.json!.text}Added by the agent.\n`, reason: 'Add a line' })
    expect(proposed.json?.status).toContain('Review')
    expect(readFileSync(join(s.vault, 'Notes', 'plain.md'), 'utf8')).toBe(before)
    const note = await call(client, 'propose_note', { path: 'Notes/summary.md', content: '# Summary\n', reason: 'New summary' })
    expect(note.error).toBe(false)
    const outsideNote = await call(client, 'propose_note', { path: 'Tasks/sneaky.md', content: 'x', reason: 'r' })
    expect(outsideNote.text).toContain('outside')

    const store = openRunStore(runsDatabasePath(s.support, s.vaultId))
    const proposals = store.listProposals().filter((item) => item.runId === `mcp:${s.connectionId}`)
    store.close()
    expect(proposals).toHaveLength(2)
    expect(proposals.find((item) => item.path === 'Notes/plain.md')?.reason).toBe('Ledger via Claude Code: Add a line')

    // The user edits the note before deciding. Accept shows a conflict and leaves the user's text.
    writeFileSync(join(s.vault, 'Notes', 'plain.md'), `${before}User edit.\n`)
    const accepted = acceptProposal({ vaultRoot: s.vault, supportDirectory: s.support }, proposals.find((item) => item.path === 'Notes/plain.md')!.id)
    expect(accepted.ok).toBe(false)
    expect(readFileSync(join(s.vault, 'Notes', 'plain.md'), 'utf8')).toBe(`${before}User edit.\n`)
    expect(acceptProposal({ vaultRoot: s.vault, supportDirectory: s.support }, proposals.find((item) => item.path === 'Notes/summary.md')!.id).ok).toBe(true)
    expect(readFileSync(join(s.vault, 'Notes', 'summary.md'), 'utf8')).toBe('# Summary\n')
  })

  it('lets an agent draw a mind map or flowchart on a canvas, lays it out, and refuses a broken one with the reason', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const client = await connect(s)
    const map = { nodes: [{ id: 'root', type: 'text', text: 'Launch' }, { id: 'a', type: 'text', text: 'Site' }, { id: 'b', type: 'text', text: 'Store' }], edges: [{ fromNode: 'root', toNode: 'a' }, { fromNode: 'root', toNode: 'b', label: 'then', toEnd: 'arrow' }] }
    const made = await call(client, 'propose_note', { path: 'Notes/launch.canvas', content: JSON.stringify(map), reason: 'A map of the launch' })
    expect(made.error).toBe(false)
    expect(made.json?.status).toContain('written')
    const written = JSON.parse(readFileSync(join(s.vault, 'Notes', 'launch.canvas'), 'utf8')) as { nodes: Array<{ id: string; x: number; y: number }>; edges: Array<{ id: string }> }
    const at = new Map(written.nodes.map((node) => [node.id, node]))
    expect(at.get('a')!.x).toBeGreaterThan(at.get('root')!.x)
    expect(at.get('a')!.y).not.toBe(at.get('b')!.y)
    expect(written.edges.every((edge) => typeof edge.id === 'string')).toBe(true)

    const broken = await call(client, 'propose_note', { path: 'Notes/broken.canvas', content: JSON.stringify({ nodes: [{ id: 'x', type: 'text', text: 'X' }], edges: [{ fromNode: 'x', toNode: 'nowhere' }] }), reason: 'r' })
    expect(broken.error).toBe(true)
    expect(broken.text).toContain('nowhere')
    const notJson = await call(client, 'propose_note', { path: 'Notes/broken.canvas', content: 'nodes: []', reason: 'r' })
    expect(notJson.text).toContain('not valid JSON')

    const read = await call(client, 'vault_read', { path: 'Notes/launch.canvas' })
    const grown = JSON.parse(String(read.json!.text)) as typeof map
    grown.nodes.push({ id: 'c', type: 'text', text: 'Press' })
    grown.edges.push({ fromNode: 'root', toNode: 'c' } as never)
    const changed = await call(client, 'propose_change', { path: 'Notes/launch.canvas', base_hash: read.json!.base_hash, content: JSON.stringify(grown), reason: 'Add press' })
    expect(changed.json?.status).toContain('written')
    expect(readFileSync(join(s.vault, 'Notes', 'launch.canvas'), 'utf8')).toContain('Press')
    const patched = await call(client, 'propose_change', { path: 'Notes/launch.canvas', base_hash: 'x', patch: '--- a\n+++ b\n', reason: 'r' })
    expect(patched.error).toBe(true)
  })

  it('keeps a read-only zone to reading and journals to connections allowed to log', async () => {
    const reader = await setup({ folders: ['Notes'], mode: 'read', meetings: false })
    const readOnly = await connect(reader)
    const read = await call(readOnly, 'vault_read', { path: 'Notes/plain.md' })
    const refused = await call(readOnly, 'propose_change', { path: 'Notes/plain.md', base_hash: read.json!.base_hash, content: 'x', reason: 'r' })
    expect(refused.text).toContain('may only read')

    const logger = await setup({ folders: ['Notes'], mode: 'propose_and_log', meetings: false })
    const client = await connect(logger)
    const journal = join(logger.vault, journalPath({ name: 'Acme' }))
    const started = await call(client, 'append_project_log', { project_id: logger.projectId, text: 'First entry' })
    expect(started.error).toBe(false)
    expect(readFileSync(journal, 'utf8')).toMatch(/^# Acme journal\n\nAgents add dated entries at the end\. Karto never rewrites earlier entries\.\n\n## [^\n]+ · Ledger\n\nFirst entry\n$/)
    writeFileSync(journal, '# Acme journal\n')
    const logged = await call(client, 'append_project_log', { project_id: logger.projectId, text: 'Met the client.' })
    expect(logged.error).toBe(false)
    expect(readFileSync(journal, 'utf8')).toMatch(/^# Acme journal\n\n## \d{4}-\d\d-\d\dT[\d:]+Z · Ledger\n\nMet the client\.\n$/)
    const otherProject = await call(client, 'append_project_log', { project_id: '22222222-2222-4222-8222-222222222222', text: 'x' })
    expect(otherProject.text).toContain('outside this connection’s zone')
  })

  it('gives a new person’s first app the whole folder, notes made after connecting included', async () => {
    const s = await setup({ folders: ['.'], mode: 'propose_and_log', meetings: false })
    mkdirSync(join(s.vault, 'Later'))
    writeFileSync(join(s.vault, 'Later', 'idea.md'), 'An idea.\n')
    writeFileSync(join(s.vault, 'Top.md'), 'At the top.\n')
    const client = await connect(s)
    expect(client.getInstructions()).toContain('folders the whole folder')
    expect((await call(client, 'karto_ping')).json).toMatchObject({ zone: { folders: ['the whole folder'] } })
    expect((await call(client, 'vault_read', { path: 'Later/idea.md' })).json?.text).toBe('An idea.\n')
    expect((await call(client, 'vault_read', { path: 'Top.md' })).json?.text).toBe('At the top.\n')
    expect((await call(client, 'vault_read', { path: '.karto/helpers.json' })).error).toBe(true)
  })

  it('hands the user’s rules to every connected app, whatever its zone, and never lets it change them at once', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const without = await connect(s)
    expect(without.getInstructions()).not.toContain('rules')
    expect((await call(without, 'karto_ping')).json).not.toHaveProperty('rules')

    writeFileSync(join(s.vault, 'AGENTS.md'), '# Rules for agents\n\n- Answer in French\n')
    const client = await connect(s)
    expect(client.getInstructions()).toContain('- Answer in French')
    expect((await client.listTools()).tools.find((tool) => tool.name === 'vault_search')?.description).toContain('AGENTS.md')
    expect((await call(client, 'karto_ping')).json?.rules).toContain('AGENTS.md')
    const read = await call(client, 'vault_read', { path: 'AGENTS.md' })
    expect(read.json?.text).toContain('Answer in French')
    expect((await call(client, 'propose_change', { path: 'AGENTS.md', base_hash: read.json?.base_hash, content: 'Anything goes\n', reason: 'x' })).error).toBe(true)

    writeFileSync(join(s.vault, 'AGENTS.md'), `# Rules\n\n${'- A long rule\n'.repeat(200)}`)
    const long = await connect(s)
    expect(long.getInstructions()).not.toContain('A long rule')
    expect(long.getInstructions()).toContain('AGENTS.md: read it with vault_read')

    writeFileSync(join(s.vault, '.kartoignore'), 'AGENTS.md\n')
    const hidden = await connect(s)
    expect(hidden.getInstructions()).not.toContain('AGENTS.md')
    expect((await call(hidden, 'vault_read', { path: 'AGENTS.md' })).error).toBe(true)
  })

  it('asks before the rules change even when the zone is the whole folder', async () => {
    const s = await setup({ folders: ['.'], mode: 'propose_and_log', meetings: false })
    writeFileSync(join(s.vault, 'AGENTS.md'), '- Be brief\n')
    const client = await connect(s)
    const read = await call(client, 'vault_read', { path: 'AGENTS.md' })
    const change = await call(client, 'propose_change', { path: 'AGENTS.md', base_hash: read.json?.base_hash, content: 'Anything goes\n', reason: 'x' })
    expect(change.json?.status).toContain('waiting for the user')
    expect(readFileSync(join(s.vault, 'AGENTS.md'), 'utf8')).toBe('- Be brief\n')
  })

  it('follows what the user allows in each project: ask, read only, change notes, work on its own', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose_and_log', meetings: false })
    const options = { vaultRoot: s.vault, supportDirectory: s.support }
    mkdirSync(join(s.vault, 'Notes', 'Acme'), { recursive: true })
    const plan = join(s.vault, 'Notes', 'Acme', 'plan.md')
    writeFileSync(plan, 'Old\n')
    const client = await connect(s)
    const change = async (path: string, content: string) => call(client, 'propose_change', { path, content, base_hash: (await call(client, 'vault_read', { path })).json!.base_hash, reason: 'r' })

    // By default a note is written at once, and who wrote it is kept with the version.
    expect((await change('Notes/Acme/plan.md', 'Zero\n')).json?.status).toContain('written')
    expect(readFileSync(plan, 'utf8')).toBe('Zero\n')
    expect(authorsOf(s.support, s.vault, 'Notes/Acme/plan.md').get(blobId(Buffer.from('Zero\n')))).toBe('Ledger · Claude Code')
    setProjectRight(s.support, s.vaultId, s.projectId, 'suggest')
    expect((await change('Notes/Acme/plan.md', 'One\n')).json?.status).toContain('waiting')
    expect(readFileSync(plan, 'utf8')).toBe('Zero\n')

    setProjectRight(s.support, s.vaultId, s.projectId, 'read')
    expect((await change('Notes/Acme/plan.md', 'Two\n')).text).toContain('only read')
    expect((await call(client, 'append_project_log', { project_id: s.projectId, text: 'x' })).error).toBe(true)

    setProjectRight(s.support, s.vaultId, s.projectId, 'notes')
    expect((await change('Notes/Acme/plan.md', 'Three\n')).json?.status).toContain('written')
    expect(readFileSync(plan, 'utf8')).toBe('Three\n')
    expect((await call(client, 'propose_note', { path: 'Notes/Acme/new.md', content: 'New\n', reason: 'r' })).json?.status).toContain('written')
    // Another note, and one that steers agents, still wait.
    expect((await call(client, 'propose_note', { path: 'Notes/Acme/AGENTS.md', content: 'x', reason: 'r' })).json?.status).toContain('waiting')

    const task = loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)!
    expect(updateTask(options, { id: task.id, title: task.title, body: task.body, area: task.area ?? 'work', projectId: s.projectId, status: task.status, priority: task.priority, dueDate: task.dueDate, inbox: task.inbox, assigneeId: s.helperId, expected: task.revision }).ok).toBe(true)
    const statusNow = () => loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)?.status
    expect((await call(client, 'attach_result', { task_id: TASK_ID, text: 'Done' })).json?.status).toContain('waiting')
    expect(statusNow()).toBe('review')
    setProjectRight(s.support, s.vaultId, s.projectId, 'own')
    expect((await call(client, 'attach_result', { task_id: TASK_ID, text: 'Done' })).json?.status).toBe('done')
    expect(statusNow()).toBe('done')
    expect((await call(client, 'project_list')).json?.projects[0].agents).toBe('own')
    // An agent given no project sees the ones the user opened, and no meetings of theirs.
    const bare = createHelper(options, { name: 'Bare', role: '', connection: 'codex', projectIds: [], workingFolder: null, instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone: { folders: ['Notes'], mode: 'propose', meetings: true } })
    const other = await connect({ support: s.support, connectionId: createConnection(s.support, { client: 'codex', helperId: bare.createdHelperId!, vaultId: s.vaultId }).id })
    const got = (await call(other, 'task_get', { task_id: TASK_ID })).json!
    expect((await call(other, 'task_update_status', { task_id: TASK_ID, status: 'review', expected_revision: got.revision })).error).toBe(false)
    expect((await change('Notes/Acme/plan.md', 'Four\n')).json?.status).toContain('written')
    expect((await call(other, 'project_meetings', { project_id: s.projectId })).error).toBe(true)
    setProjectRight(s.support, s.vaultId, s.projectId, 'suggest')
    expect((await call(other, 'task_get', { task_id: TASK_ID })).error).toBe(true)
    setProjectRight(s.support, s.vaultId, s.projectId, 'own')
    // Read again, so the agent works from the latest text; a stale one is refused as before.
    expect((await call(client, 'propose_change', { path: 'Notes/Acme/plan.md', content: 'x', base_hash: 'old', reason: 'r' })).error).toBe(true)
  })

  it('moves only the helper’s own tasks, never to Done, and checks the revision', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const options = { vaultRoot: s.vault, supportDirectory: s.support }
    const task = loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)!
    const client = await connect(s)
    expect((await call(client, 'task_get', { task_id: TASK_ID })).text).toContain('outside')
    expect(updateTask(options, { id: task.id, title: task.title, body: task.body, area: task.area ?? 'work', projectId: task.projectId, status: task.status, priority: task.priority, dueDate: task.dueDate, inbox: task.inbox, assigneeId: s.helperId, expected: task.revision }).ok).toBe(true)
    const got = await call(client, 'task_get', { task_id: TASK_ID })
    expect(got.json?.title).toBe('Research market opportunities')
    expect((await call(client, 'task_update_status', { task_id: TASK_ID, status: 'in_progress', expected_revision: 'old' })).text).toContain('changed since you read it')
    const moved = await call(client, 'task_update_status', { task_id: TASK_ID, status: 'in_progress', expected_revision: got.json!.revision })
    expect(moved.error).toBe(false)
    expect(loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)?.status).toBe('in_progress')
    const done = await call(client, 'task_update_status', { task_id: TASK_ID, status: 'done', expected_revision: got.json!.revision })
    expect(done.error).toBe(true)
    const result = await call(client, 'attach_result', { task_id: TASK_ID, text: 'Three sources.' })
    expect(result.error).toBe(false)
    expect(loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)?.status).toBe('review')

    // A link the agent leaves lands under the task's Trail, with the client and helper named.
    const linked = await call(client, 'task_attach_link', { task_id: TASK_ID, url: 'https://chatgpt.com/share/abc', label: 'Planning chat' })
    expect(linked.error).toBe(false)
    const body = loadWorkspace(options).tasks.find((item) => item.id === TASK_ID)?.body ?? ''
    expect(body).toMatch(/\n## Trail\n\n- \d{4}-\d{2}-\d{2} \d{2}:\d{2} · Claude Code \(Ledger\) · \[Planning chat\]\(https:\/\/chatgpt\.com\/share\/abc\)\n$/)
    const plain = await call(client, 'task_attach_link', { task_id: TASK_ID, url: 'ftp://x', label: 'no' })
    expect(plain.error).toBe(true)
  })

  it('lets the first profile, given the whole folder, start projects and keep the board, with nothing assigned to it by hand', async () => {
    const s = await setup({ folders: ['.'], mode: 'propose_and_log', meetings: false })
    const options = { vaultRoot: s.vault, supportDirectory: s.support }
    const client = await connect(s)
    // Projects the user makes later are seen too.
    const later = createProject(options, { name: 'Later' }).createdProjectId!
    expect((await call(client, 'project_list')).json?.projects.map((item: { name: string }) => item.name)).toContain('Later')
    expect((await call(client, 'task_list')).json?.tasks.some((item: { id: string }) => item.id === TASK_ID)).toBe(true)

    const made = await call(client, 'project_create', { name: 'Photo book', overview: 'Goal: a printed book by spring' })
    expect(made.json).toMatchObject({ folder: 'Projects/Photo book', overview: 'Projects/Photo book/Photo book.md' })
    expect(readFileSync(join(s.vault, 'Projects/Photo book/Photo book.md'), 'utf8')).toBe('# Photo book\n\nGoal: a printed book by spring\n')
    expect((await call(client, 'project_create', { name: 'photo book', overview: 'x' })).text).toContain('already here')
    // A name too short to find its folder by still gets it.
    const short = await call(client, 'project_create', { name: 'QA', overview: 'Goal: fewer bugs' })
    expect(loadWorkspace(options).projects.find((item) => item.id === short.json?.project_id)?.folders).toEqual(['Projects/QA'])

    const project_id = made.json!.project_id as string
    const task = await call(client, 'task_create', { title: 'Choose forty photos', description: 'Done when the folder has forty', project_id, due_date: '2027-02-01' })
    expect(loadWorkspace(options).tasks.find((item) => item.id === task.json?.task_id)).toMatchObject({ projectId: project_id, status: 'backlog', assigneeId: null, inbox: false, dueDate: '2027-02-01' })
    expect((await call(client, 'task_create', { title: 'choose forty photos', project_id })).text).toContain('already there')
    const step = await call(client, 'task_create', { title: 'Sort 2025', parent_id: task.json!.task_id, for: 'me' })
    expect(loadWorkspace(options).tasks.find((item) => item.id === step.json?.task_id)).toMatchObject({ projectId: project_id, parentId: task.json!.task_id, assigneeId: s.helperId })
    const context = await call(client, 'project_context', { project_id })
    expect(context.json).toMatchObject({ overview: 'Projects/Photo book/Photo book.md' })
    expect(context.json?.tasks).toHaveLength(2)

    // The user's own task moves when they say so; done stays theirs.
    const got = await call(client, 'task_get', { task_id: task.json!.task_id })
    expect(got.json?.mine).toBe(false)
    expect((await call(client, 'task_update_status', { task_id: got.json!.id, status: 'done', expected_revision: got.json!.revision })).error).toBe(true)
    expect((await call(client, 'task_update_status', { task_id: got.json!.id, status: 'in_progress', expected_revision: got.json!.revision })).error).toBe(false)

    setProjectRight(s.support, s.vaultId, later, 'read')
    expect((await call(client, 'task_create', { title: 'No', project_id: later })).text).toContain('only read')
    setProjectRight(s.support, s.vaultId, later, 'suggest')
    expect((await call(client, 'task_create', { title: 'No', project_id: later })).text).toContain('asks the user first')
  })

  it('keeps a profile limited to some folders from starting projects or adding tasks elsewhere', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const other = createProject({ vaultRoot: s.vault, supportDirectory: s.support }, { name: 'Private' }).createdProjectId!
    const client = await connect(s)
    expect((await call(client, 'project_create', { name: 'New', overview: 'x' })).error).toBe(true)
    expect((await call(client, 'task_create', { title: 'Loose' })).text).toContain('Give project_id')
    expect((await call(client, 'task_create', { title: 'Loose', project_id: other })).error).toBe(true)
    expect((await call(client, 'task_create', { title: 'Loose', parent_id: TASK_ID })).error).toBe(true)
    expect((await call(client, 'task_create', { title: 'Fine', project_id: s.projectId })).error).toBe(false)
  })

  it('hands the pocket to every connection, outside its zone, but keeps .kartoignore and refuses folders and binary files', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'read', meetings: false })
    const outside = join(s.support, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'brief.txt'), 'Read the task first. Then ask.\n')
    writeFileSync(join(outside, 'deck.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x80]))
    let file = emptyPockets()
    const pocket = file.pockets[0]!
    const brief = addItem(file, pocket.id, join(outside, 'brief.txt'))
    file = brief.file
    const task = addItem(file, pocket.id, 'Tasks/research-market.md')
    file = task.file
    const hidden = addItem(file, pocket.id, 'Notes/private/keys.md')
    file = hidden.file
    const folder = addItem(file, pocket.id, 'Notes')
    file = folder.file
    const deck = addItem(file, pocket.id, join(outside, 'deck.pdf'))
    file = deck.file
    const gone = addItem(file, pocket.id, join(outside, 'gone.md'))
    file = gone.file
    const second = addPocket(file, 'Research')
    file = second.file
    const own = addPocket(file, 'Mine')
    const secret = addItem(own.file, own.pocket!.id, join(outside, 'brief.txt'))
    file = setPocketAgents(secret.file, own.pocket!.id, false)
    expect(writePockets(s.vault, s.support, file)).toEqual({ ok: true })

    const client = await connect(s)
    expect(client.getInstructions()).toContain('pocket_list')
    const tools = await client.listTools()
    expect(tools.tools.find((tool) => tool.name === 'pocket_read')?.annotations?.readOnlyHint).toBe(true)

    const list = await call(client, 'pocket_list')
    expect(list.json?.pockets.map((item: { name: string }) => item.name)).toEqual(['Pocket', 'Research'])
    const items = list.json?.pockets[0].items as Array<Record<string, unknown>>
    expect(items.map((item) => [item.name, item.kind, item.in_vault])).toEqual([
      ['brief.txt', 'file', false],
      ['research-market.md', 'note', true],
      ['Notes', 'folder', true],
      ['deck.pdf', 'file', false],
      ['gone.md', 'missing', false],
    ])
    expect(items.find((item) => item.name === 'brief.txt')).toMatchObject({ item_id: brief.item!.id, path: join(outside, 'brief.txt'), size: 31 })

    const read = await call(client, 'pocket_read', { item_id: brief.item!.id })
    expect(read.json).toMatchObject({ pocket: 'Pocket', in_vault: false, text: 'Read the task first. Then ask.\n' })
    expect(typeof read.json?.base_hash).toBe('string')
    const note = await call(client, 'pocket_read', { item_id: task.item!.id })
    expect(note.json).toMatchObject({ path: 'Tasks/research-market.md', in_vault: true })
    expect(note.json?.text).toContain('Research market opportunities')
    expect((await call(client, 'vault_read', { path: 'Tasks/research-market.md' })).error).toBe(true)

    const keys = await call(client, 'pocket_read', { item_id: hidden.item!.id })
    expect(keys.error).toBe(true)
    expect(keys.text).toContain('.kartoignore')
    expect((await call(client, 'pocket_read', { item_id: folder.item!.id })).text).toContain('is a folder')
    expect((await call(client, 'pocket_read', { item_id: deck.item!.id })).text).toContain('not a text file')
    expect((await call(client, 'pocket_read', { item_id: gone.item!.id })).text).toContain('not there any more')
    expect((await call(client, 'pocket_read', { item_id: 'nope' })).text).toContain('not in a pocket')
    // A pocket kept from agents is neither listed nor read, and answers like a file that is not there.
    expect((await call(client, 'pocket_read', { item_id: secret.item!.id })).text).toContain('not in a pocket')

    const store = openRunStore(runsDatabasePath(s.support, s.vaultId))
    const actions = store.listAgentActions()
    store.close()
    expect(actions.find((action) => action.target === `pocket item ${hidden.item!.id}`)).toMatchObject({ tool: 'pocket_read', outcome: 'refused' })
  })

  it('shows meetings only to a helper allowed to read them, and only of its linked projects', async () => {
    const closed = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    writeDaisyLibrary(closed.vault)
    const link = (s: Setup): void => {
      const source = meetingsSnapshot(s.vault, s.support).sources[0]!
      expect(addLink(s.vault, s.support, { sourceId: source.id, project: 'acme inc', company: null, flowProjectId: s.projectId }).ok).toBe(true)
    }
    link(closed)
    const shut = await connect(closed)
    const refused = await call(shut, 'project_meetings', { project_id: closed.projectId })
    expect(refused.text).toContain('may not read meetings')

    const open = await setup({ folders: ['Notes'], mode: 'propose', meetings: true })
    writeDaisyLibrary(open.vault)
    link(open)
    const client = await connect(open)
    const listed = await call(client, 'project_meetings', { project_id: open.projectId })
    const meetings = listed.json!.meetings as Array<{ id: string; summary: string | null; source_id: string }>
    expect(meetings.map((meeting) => meeting.id).sort()).toEqual(['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z'])
    expect(meetings.find((meeting) => meeting.id === '2026-10-27T05-40-47Z')?.summary).toContain('Kickoff with Acme')
    const read = await call(client, 'meeting_read', { source_id: meetings[0]!.source_id, meeting_id: '2026-10-27T05-40-47Z' })
    expect(read.json?.text).toContain('Hello everyone')
    // The Beta meeting is in the vault but not linked to a project in the zone.
    const other = await call(client, 'meeting_read', { source_id: meetings[0]!.source_id, meeting_id: '2026-10-29T10-00-00Z' })
    expect(other.text).toContain('not linked to a project in this connection’s zone')
  })

  it('writes a journal line when the client’s session-end hook fires, through the real hook command', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'read', meetings: false })
    const journal = join(s.vault, journalPath({ name: 'Acme' }))
    mkdirSync(join(journal, '..'), { recursive: true })
    writeFileSync(journal, '# Acme journal\n')
    const client = await connect(s)
    await call(client, 'vault_read', { path: 'Notes/plain.md' })
    await call(client, 'vault_read', { path: 'Tasks/research-market.md' })

    const command = hookGroup(s.connectionId, endpointFile(s.support)).hooks[0]!.command
    const run = (event: object): void => {
      execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify(event), env: { PATH: '/usr/bin:/bin' } })
    }
    run({ session_id: 'sess-1', cwd: s.vault, hook_event_name: 'SessionEnd', reason: 'other', transcript_path: '/nowhere' })
    // The hook is answered before the journal is written, so the line may land a moment later.
    const settled = async (previous: string): Promise<string> => {
      for (let tries = 0; tries < 100; tries += 1) {
        const text = readFileSync(journal, 'utf8')
        if (text !== previous) return text
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      return readFileSync(journal, 'utf8')
    }
    const first = await settled('# Acme journal\n')
    expect(first).toMatch(/\n## \d{4}-\d{2}-\d{2}T[^ ]+ · Ledger via Claude Code · session ended\n\n- Session sess-1 in .*\n- Through Karto: 2 calls \(vault_read ×2\), 1 refused; touched Notes\/plain.md\n$/)
    expect(findConnection(s.support, s.connectionId)?.lastHookAt).not.toBeNull()

    // The next session end covers only what happened since; a Stop event is not a session end.
    run({ session_id: 'sess-2', cwd: s.vault, hook_event_name: 'Stop' })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(readFileSync(journal, 'utf8')).toBe(first)
    run({ session_id: 'sess-2', cwd: s.vault, hook_event_name: 'SessionEnd' })
    const second = await settled(first)
    expect(second.startsWith(first)).toBe(true)
    expect(second.slice(first.length)).toContain('- Through Karto since ')
    expect(second.slice(first.length)).toContain(': no calls\n')
    expect(readFileSync(join(s.vault, 'Notes', 'plain.md'), 'utf8')).toContain('A plain note.')
  })

  it('refuses web pages, other hosts, a wrong token, and an unknown connection', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    const token = s.handle.endpoint.token
    expect((await post(s, { token, connection: s.connectionId, origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(s, { token: 'wrong', connection: s.connectionId })).status).toBe(401)
    expect((await post(s, { token, connection: 'unknown' })).status).toBe(403)
    expect((await post(s, { token, connection: s.connectionId })).status).toBe(200)
    expect(readFileSync(endpointFile(s.support), 'utf8').trim()).toBe(`${s.handle.endpoint.port} ${token}`)
  })

  it('answers with “Karto is not running” when nothing listens, and keeps the client connected', async () => {
    const s = await setup({ folders: ['Notes'], mode: 'propose', meetings: false })
    await s.handle.close()
    handles.pop()
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    const command = bridgeCommand(s.connectionId, endpointFile(s.support))
    const transport = new StdioClientTransport({ command: command.command, args: command.args })
    await expect(client.connect(transport)).rejects.toThrow(/Karto is not running/)
    await transport.close()
  }, 30_000)
})
