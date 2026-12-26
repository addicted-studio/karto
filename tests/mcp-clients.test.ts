import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { connectClient, copyableConfig, detectClients, disconnectClient, setFlowEntry, type ClientEnvironment } from '../src/mcp/clients'
import type { McpConnection } from '../src/shared/agents'

const roots: string[] = []
const REAL_CODEX = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
const REAL_CLAUDE = join(process.env.HOME ?? '', '.local', 'bin', 'claude')

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function environment(extra: Partial<ClientEnvironment> = {}): ClientEnvironment & { root: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-clients-'))
  roots.push(root)
  const home = join(root, 'home')
  const applications = join(root, 'Applications')
  mkdirSync(home, { recursive: true })
  mkdirSync(applications, { recursive: true })
  return {
    root,
    home,
    applications,
    env: { PATH: '/usr/bin:/bin', HOME: home, CODEX_HOME: join(home, '.codex') },
    supportDirectory: join(root, 'support'),
    endpointFile: join(root, 'support', 'mcp-endpoint'),
    ...extra,
  }
}

function connection(client: McpConnection['client'], id = '11111111-2222-4333-8444-555555555555'): McpConnection {
  return { id, client, helperId: 'helper', vaultId: 'vault', createdAt: '2026-11-02T00:00:00.000Z', lastCallAt: null, verifiedAt: null, lastHookAt: null }
}

const DESKTOP_CONFIG = `{
    "mcpServers": {
        "daisy": {
            "command": "/bin/sh",
            "args": ["-c", "echo daisy"]
        }
    },
    "preferences": { "sidebarMode": "chat" },
    "coworkUserFilesPath": "/Users/me/Cowork"
}
`

describe('connecting local AI apps', () => {
  it('adds one karto entry to Claude Desktop, replaces it on reconnect, and removing it gives back the same bytes', async () => {
    const env = environment()
    mkdirSync(join(env.applications!, 'Claude.app'))
    const file = join(env.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, DESKTOP_CONFIG)
    expect(detectClients(env, []).find((card) => card.kind === 'claude-desktop')).toMatchObject({ state: 'found', canConnect: true })

    const first = connection('claude-desktop')
    expect((await connectClient(env, 'claude-desktop', first)).ok).toBe(true)
    const written = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(written.mcpServers)).toEqual(['daisy', 'karto'])
    expect(written.mcpServers.karto.command).toBe('/bin/sh')
    expect(written.mcpServers.karto.args.slice(2)).toEqual(['karto-mcp', first.id, env.endpointFile])
    expect(written.preferences).toEqual({ sidebarMode: 'chat' })
    expect(readFileSync(file, 'utf8')).toContain('        "karto": {')
    expect(detectClients(env, [first]).find((card) => card.kind === 'claude-desktop')?.state).toBe('connected')
    expect(detectClients(env, [{ ...first, verifiedAt: '2026-11-02T00:01:00.000Z' }]).find((card) => card.kind === 'claude-desktop')?.state).toBe('verified')

    const second = connection('claude-desktop', '99999999-2222-4333-8444-555555555555')
    await connectClient(env, 'claude-desktop', second)
    const again = JSON.parse(readFileSync(file, 'utf8'))
    expect(Object.keys(again.mcpServers)).toEqual(['daisy', 'karto'])
    expect(again.mcpServers.karto.args[3]).toBe(second.id)

    expect((await disconnectClient(env, 'claude-desktop')).ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe(DESKTOP_CONFIG)
    expect(readdirSync(join(env.supportDirectory, 'config-backups')).length).toBe(3)
  })

  it('keeps a bloom server of another app: only entries Karto made under an old name are replaced', async () => {
    const env = environment()
    mkdirSync(join(env.applications!, 'Claude.app'))
    const file = join(env.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    mkdirSync(join(file, '..'), { recursive: true })
    const old = connection('claude-desktop', '99999999-2222-4333-8444-555555555555')
    writeFileSync(file, JSON.stringify({ mcpServers: { bloom: { command: '/usr/local/bin/daisy-bloom', args: ['serve'] }, flow: { command: '/bin/sh', args: ['-c', '<bridge>', 'flow-mcp', old.id, '/tmp/endpoint'] } } }, null, 2))
    expect((await connectClient(env, 'claude-desktop', connection('claude-desktop'))).ok).toBe(true)
    const servers = JSON.parse(readFileSync(file, 'utf8')).mcpServers
    expect(Object.keys(servers).sort()).toEqual(['bloom', 'karto'])
    expect(servers.bloom).toEqual({ command: '/usr/local/bin/daisy-bloom', args: ['serve'] })
  })

  it('leaves an invalid config alone and offers the config to copy', async () => {
    const env = environment()
    mkdirSync(join(env.applications!, 'Claude.app'))
    const file = join(env.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{ "mcpServers": { broken ')
    const card = detectClients(env, []).find((item) => item.kind === 'claude-desktop')
    expect(card).toMatchObject({ canConnect: false })
    expect(card?.detail).toContain('not valid JSON')
    const result = await connectClient(env, 'claude-desktop', connection('claude-desktop'))
    expect(result.ok).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('{ "mcpServers": { broken ')
    const copied = copyableConfig(connection('other'), env.endpointFile)
    expect(JSON.parse(copied.json).mcpServers.karto.args[2]).toBe('karto-mcp')
    expect(copied.toml).toContain('[mcp_servers.karto]')
  })

  it('creates a Cursor config when there is none yet, and says what is missing elsewhere', async () => {
    const env = environment()
    mkdirSync(join(env.home, '.cursor'))
    const cards = detectClients(env, [])
    expect(cards.find((card) => card.kind === 'cursor')?.state).toBe('found')
    expect(cards.find((card) => card.kind === 'claude-desktop')?.state).toBe('not_installed')
    expect(cards.find((card) => card.kind === 'codex')?.state).toBe('not_installed')
    expect(cards.find((card) => card.kind === 'other')?.detail).toContain('Browser and phone apps cannot reach this Mac')
    mkdirSync(join(env.applications!, 'ChatGPT.app'))
    expect(detectClients(env, []).find((card) => card.kind === 'codex')?.state).toBe('needs_update')
    // Grok Bot is offered only when its app is there, and always as a config to paste: Karto does not write its settings.
    expect(detectClients(env, []).find((card) => card.kind === 'grok-bot')).toMatchObject({ state: 'not_installed', canConnect: false })
    mkdirSync(join(env.applications!, 'Grok Bot.app'))
    expect(detectClients(env, []).find((card) => card.kind === 'grok-bot')).toMatchObject({ state: 'found', canConnect: true, configPreview: null })
    expect((await connectClient(env, 'grok-bot', connection('grok-bot'))).message).toBe('Copy the config into your app.')
    await connectClient(env, 'cursor', connection('cursor'))
    expect(JSON.parse(readFileSync(join(env.home, '.cursor', 'mcp.json'), 'utf8')).mcpServers.karto.command).toBe('/bin/sh')
  })

  it.skipIf(!existsSync(REAL_CODEX))('adds and removes Karto with the Codex CLI that ships in ChatGPT, keeping the rest of config.toml', async () => {
    const env = environment({ applications: '/Applications' })
    const original = '# my settings\nmodel = "gpt-5.5" # keep\n\n[mcp_servers.other]\ncommand = "/bin/echo"\nargs = ["hi"]\n'
    mkdirSync(join(env.home, '.codex'))
    const file = join(env.home, '.codex', 'config.toml')
    writeFileSync(file, original)
    expect(detectClients(env, []).find((card) => card.kind === 'codex')?.state).toBe('found')
    const link = connection('codex')
    const added = await connectClient(env, 'codex', link)
    expect(added).toMatchObject({ ok: true })
    const text = readFileSync(file, 'utf8')
    expect(text.startsWith(original.trimEnd())).toBe(true)
    expect(text).toContain('[mcp_servers.karto]')
    expect(text).toContain(link.id)
    expect(detectClients(env, [link]).find((card) => card.kind === 'codex')?.state).toBe('connected')
    // Connecting again replaces the entry instead of adding a second one.
    const next = connection('codex', '99999999-2222-4333-8444-555555555555')
    await connectClient(env, 'codex', next)
    expect(readFileSync(file, 'utf8').match(/\[mcp_servers\.karto\]/g)).toHaveLength(1)
    expect((await disconnectClient(env, 'codex')).ok).toBe(true)
    expect(readFileSync(file, 'utf8').trimEnd()).toBe(original.trimEnd())
  }, 60_000)

  it.skipIf(!existsSync(REAL_CLAUDE))('adds and removes Karto with the Claude Code CLI', async () => {
    const env = environment()
    const config = join(env.root, 'claude-config')
    mkdirSync(config)
    env.env = { ...env.env, PATH: `${join(process.env.HOME ?? '', '.local', 'bin')}:/usr/bin:/bin`, CLAUDE_CONFIG_DIR: config }
    const link = connection('claude-code')
    const added = await connectClient(env, 'claude-code', link)
    expect(added).toMatchObject({ ok: true })
    const saved = JSON.parse(readFileSync(join(config, '.claude.json'), 'utf8'))
    expect(saved.mcpServers.karto.args).toContain(link.id)
    expect(detectClients(env, [link]).find((card) => card.kind === 'claude-code')?.state).toBe('connected')
    expect((await disconnectClient(env, 'claude-code')).ok).toBe(true)
    expect(JSON.parse(readFileSync(join(config, '.claude.json'), 'utf8')).mcpServers?.karto).toBeUndefined()
  }, 60_000)
})

describe('editing a JSON config by one entry', () => {
  const entry = { command: '/bin/sh', args: ['-c', 'script', 'karto-mcp', 'id', '/x/mcp-endpoint'] }
  const shapes: Record<string, string> = {
    'one-line siblings': '{\n    "mcpServers": {\n        "daisy": { "command": "/bin/sh", "args": ["-c", "true"] }\n    },\n    "preferences": { "sidebarMode": "chat" }\n}\n',
    'no mcpServers': '{\n  "theme": "dark"\n}\n',
    'empty file object': '{}\n',
    'empty mcpServers': '{\n  "mcpServers": {},\n  "x": 1\n}\n',
    tabs: '{\n\t"mcpServers": {\n\t\t"a": {\n\t\t\t"command": "a"\n\t\t}\n\t}\n}\n',
    crlf: '{\r\n  "mcpServers": {\r\n    "a": { "url": "http://x" }\r\n  }\r\n}\r\n',
    comments: '{\n  // mine\n  "mcpServers": {\n    "a": { "url": "http://x" } // keep\n  }\n}\n',
  }
  for (const [name, text] of Object.entries(shapes)) {
    it(`adds karto and removing it gives back the same bytes: ${name}`, () => {
      const added = setFlowEntry(text, entry)
      expect(added).toContain('"karto"')
      expect(added.startsWith(text.slice(0, text.indexOf('{') + 1))).toBe(true)
      expect(setFlowEntry(added, undefined)).toBe(text === '{\n  "mcpServers": {},\n  "x": 1\n}\n' ? '{\n  "x": 1\n}\n' : text)
    })
  }

  it('replaces an existing karto entry in place and leaves its neighbours alone', () => {
    const text = '{\n  "mcpServers": {\n    "karto": { "command": "old" },\n    "b": { "url": "http://b" }\n  }\n}\n'
    const replaced = setFlowEntry(text, entry)
    expect(replaced).toContain('"b": { "url": "http://b" }')
    expect(replaced).not.toContain('"old"')
    expect(replaced.match(/"karto"/g)).toHaveLength(1)
    expect(setFlowEntry(replaced, undefined)).toBe('{\n  "mcpServers": {\n    "b": { "url": "http://b" }\n  }\n}\n')
  })
})
