import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GUIDE_TOPICS, guideIndex, guideTopic } from '../src/domain/agent-guide'
import { createHelper } from '../src/domain/workspace'
import { readVaultId } from '../src/domain/flow-store'
import { loadWorkspace } from '../src/domain/workspace'
import { indexDatabasePath, rebuildVaultIndex } from '../src/indexer/vault-index'
import { checkAgentBase } from '../src/mcp/base-check'
import { createConnection } from '../src/mcp/connections'
import { flowTools, runTool, serverInstructions, type ToolContext } from '../src/mcp/tools'
import { STARTER_RULES } from '../src/shared/agent-rules'
import { WHOLE_FOLDER } from '../src/shared/helpers'
import { writeVault } from './support/fixture-vault'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function agent(): { context: ToolContext; call: (name: string, args?: Record<string, unknown>) => { error: boolean; text: string; json: any }; index: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'karto-guide-'))
  roots.push(root)
  const vault = join(root, 'vault')
  const support = join(root, 'support')
  writeVault(vault)
  const options = { vaultRoot: vault, supportDirectory: support }
  const made = createHelper(options, { name: 'Assistant', role: '', connection: 'claude', projectIds: [], workingFolder: null, instructions: '', model: null, parallelLimit: 1, autoPickup: false, grok: null, zone: { folders: [WHOLE_FOLDER], mode: 'propose_and_log', meetings: false } })
  const vaultId = readVaultId(vault)!
  const context: ToolContext = { ...options, vaultId, connection: createConnection(support, { client: 'claude-code', helperId: made.createdHelperId!, vaultId }), helper: loadWorkspace(options).helpers.find((item) => item.id === made.createdHelperId)! }
  const index = (): void => { rebuildVaultIndex(indexDatabasePath(support, vault), vault) }
  index()
  return {
    context,
    index,
    call: (name, args = {}) => {
      const result = runTool(flowTools().find((tool) => tool.name === name)!, context, args)
      const text = result.content[0]!.text
      return { error: result.isError === true, text, json: result.isError ? null : JSON.parse(text) }
    },
  }
}

/** The view a topic gives, from `filters:` to the first line that is no longer YAML. */
function viewIn(text: string): string {
  const lines = text.slice(text.indexOf('\nfilters:') + 1).split('\n')
  const end = lines.findIndex((line, at) => at > 0 && (line.trim() === '' || line.startsWith('- ')))
  return `${(end < 0 ? lines : lines.slice(0, end)).join('\n')}\n`
}

describe('karto_guide: an agent learns what Karto can do', () => {
  it('points every agent at the guide before it has called anything', () => {
    const { context } = agent()
    const start = serverInstructions(context).slice(0, 512)
    expect(start).toContain('karto_guide')
    expect(start).toContain('content plan')
    expect(STARTER_RULES).toContain('karto_guide')
  })

  it('does not show a note that repeats its file name as a heading, which the rules forbid', () => {
    const examples = GUIDE_TOPICS.filter((topic) => topic.id === 'content-plan' || topic.id === 'clients').map((topic) => topic.text).join('\n')
    expect(examples).not.toMatch(/^# /m)
    expect(STARTER_RULES).toContain('Do not repeat it as a heading')
  })

  it('lists the topics, gives the steps for one, and names only tools that exist', () => {
    const { call } = agent()
    expect(call('karto_guide').json.topics.map((item: any) => item.topic)).toEqual(GUIDE_TOPICS.map((topic) => topic.id))
    expect(call('karto_guide', { topic: 'canvas' }).json.how).toContain('.canvas')
    expect(call('karto_guide', { topic: 'mind-map' }).json.topics).toHaveLength(GUIDE_TOPICS.length)
    const tools = new Set(flowTools().map((tool) => tool.name))
    const text = GUIDE_TOPICS.map((topic) => topic.text).join('\n') + guideIndex().next
    const named = new Set(text.match(/\b(?:karto|vault|propose|project|task|base|page|pocket|meeting|append|attach|disk)_[a-z_]+\b/g))
    for (const other of ['project_id', 'project_meetings', 'parent_id']) named.delete(other)
    expect([...named].filter((name) => !tools.has(name))).toEqual([])
    expect(tools.has('project_meetings')).toBe(true)
  })

  it('makes a content plan by its own steps, and the user sees the board and the calendar', () => {
    const { context, call, index } = agent()
    const text = guideTopic('content-plan')!.how
    const place = 'Projects/Shop/Content plan'
    const view = viewIn(text).replace('file.inFolder("Content plan")', `file.inFolder("${place}")`)
    expect(call('propose_note', { path: `${place}.base`, content: view, reason: 'Content plan' }).json.status).toContain('written')
    const post = text.slice(text.indexOf('---\nstatus:'), text.indexOf('\n\nstatus is'))
    expect(call('propose_note', { path: `${place}/Opening.md`, content: post, reason: 'Post' }).json.status).toContain('written')
    index()
    expect(call('base_query', { path: `${place}.base` }).json).toMatchObject({ folder: place, view: { name: 'Plan', type: 'board' }, pages: [{ name: 'Opening', column: 'planned' }] })
    expect(call('base_query', { path: `${place}.base`, view: 'Calendar' }).json.pages[0].day).toBe('2027-01-15')
    expect(existsSync(join(context.vaultRoot, `${place}.base`))).toBe(true)
  })

  it('gives views that Karto keeps, for a list of anything and for clients', () => {
    for (const id of ['views', 'clients', 'content-plan']) expect(checkAgentBase(viewIn(guideTopic(id)!.how), { isNew: true }), id).toEqual({ ok: true })
  })

  it('refuses a view that would open empty, and says what is wrong', () => {
    const { context, call } = agent()
    const send = (content: string) => call('propose_note', { path: 'Books.base', content, reason: 'r' }).text
    expect(send('views: [')).toContain('not valid YAML')
    expect(send('filters: x\n')).toContain('"views" list')
    expect(send('views:\n  - type: board\n    name: B\n')).toMatch(/type "board"; use table, kanban/)
    expect(send('views:\n  - type: table\n')).toContain('every note')
    expect(existsSync(join(context.vaultRoot, 'Books.base'))).toBe(false)
    const good = viewIn(guideTopic('views')!.how)
    call('propose_note', { path: 'Books.base', content: good, reason: 'r' })
    const hash = call('vault_read', { path: 'Books.base' }).json.base_hash
    expect(call('propose_change', { path: 'Books.base', base_hash: hash, content: good.replace('type: kanban', 'type: wall'), reason: 'r' }).text).toContain('"wall"')
    expect(readFileSync(join(context.vaultRoot, 'Books.base'), 'utf8')).toBe(good)
  })
})
