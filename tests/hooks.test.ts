import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ClientEnvironment } from '../src/mcp/clients'
import { hookConnectionIn, hookFile, hookGroup, hookState, previewHook, setHook, setHookEntry } from '../src/mcp/hooks'
import type { McpConnection } from '../src/shared/agents'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const ID = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'

function environment(): ClientEnvironment & { root: string } {
  const root = mkdtempSync(join(tmpdir(), 'flow-hooks-'))
  roots.push(root)
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  return { root, home, env: { PATH: '/usr/bin:/bin', HOME: home }, supportDirectory: join(root, 'support'), endpointFile: join(root, 'support', 'mcp-endpoint') }
}

function connection(id = ID): McpConnection {
  return { id, client: 'claude-code', helperId: 'helper', vaultId: 'vault', createdAt: '2026-11-03T00:00:00.000Z', lastCallAt: null, verifiedAt: null, lastHookAt: null }
}

const CLAUDE_SETTINGS = `{
  "theme": "dark",
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "/usr/local/bin/lint" }]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [{ "type": "command", "command": "say bye" }]
      }
    ]
  },
  "extraKnownMarketplaces": { "x": { "source": { "source": "github", "repo": "a/b" } } }
}
`

describe('session-end hooks', () => {
  it('adds one group beside existing hooks, replaces it on a new connection, and removal gives the bytes back', () => {
    const group = hookGroup(ID, '/tmp/endpoint')
    expect(group.hooks[0]).toMatchObject({ type: 'command', timeout: 3 })
    expect(group.hooks[0]!.command).toContain(`flow-hook ${ID} /tmp/endpoint`)
    expect(group.hooks[0]!.command).toContain('/hook"')

    const added = setHookEntry(CLAUDE_SETTINGS, group)
    expect(hookConnectionIn(added)).toBe(ID)
    expect(added).toContain('"command": "say bye"')
    expect(added).toContain('"matcher": "Edit|Write"')
    expect(added.startsWith('{\n  "theme": "dark",\n  "hooks": {\n    "PostToolUse": [')).toBe(true)
    expect(JSON.parse(added).hooks.SessionEnd).toHaveLength(2)
    expect(JSON.parse(added).extraKnownMarketplaces.x.source.repo).toBe('a/b')

    const replaced = setHookEntry(added, hookGroup(OTHER, '/tmp/endpoint'))
    expect(hookConnectionIn(replaced)).toBe(OTHER)
    expect(JSON.parse(replaced).hooks.SessionEnd).toHaveLength(2)
    expect(setHookEntry(replaced, undefined)).toBe(CLAUDE_SETTINGS)
    expect(setHookEntry(CLAUDE_SETTINGS, undefined)).toBe(CLAUDE_SETTINGS)
  })

  it('creates "hooks" and "SessionEnd" when the file has none, and takes them away again', () => {
    for (const text of ['{}\n', '{\n  "theme": "dark"\n}\n', '{\n    "hooks": {\n        "Stop": []\n    }\n}\n']) {
      const added = setHookEntry(text, hookGroup(ID, '/e'))
      expect(hookConnectionIn(added)).toBe(ID)
      expect(JSON.parse(added).hooks.SessionEnd[0].hooks[0].timeout).toBe(3)
      expect(setHookEntry(added, undefined)).toBe(text)
    }
    expect(() => setHookEntry('[]', hookGroup(ID, '/e'))).toThrow()
    expect(() => setHookEntry('{"hooks": {"SessionEnd": {}}}', hookGroup(ID, '/e'))).toThrow()
    expect(hookConnectionIn('{"hooks": 1}')).toBeNull()
  })

  it('installs into the client’s file with a backup, previews the exact diff first, and never touches an invalid file', () => {
    const env = environment()
    const claudeFile = hookFile(env, 'claude-code')
    expect(claudeFile).toBe(join(env.home, '.claude', 'settings.json'))
    expect(hookFile({ ...env, env: { ...env.env, CODEX_HOME: '/x/codex' } }, 'codex')).toBe('/x/codex/hooks.json')
    expect(hookState(env, 'claude-code', connection())).toBe('off')

    const preview = previewHook(env, 'claude-code', connection(), true)
    expect(preview).toMatchObject({ path: '~/.claude/settings.json' })
    expect((preview as { diff: string }).diff).toContain('+    "SessionEnd": [')
    expect(readdirSync(env.home)).toEqual([])

    expect(setHook(env, 'claude-code', connection(), true)).toMatchObject({ ok: true })
    expect(hookState(env, 'claude-code', connection())).toBe('on')
    expect(hookState(env, 'claude-code', connection(OTHER))).toBe('off')
    expect(JSON.parse(readFileSync(claudeFile, 'utf8')).hooks.SessionEnd[0].hooks[0].command).toContain(`flow-hook ${ID} `)
    expect(existsSync(join(env.supportDirectory, 'config-backups'))).toBe(false)

    mkdirSync(join(env.home, '.codex'))
    writeFileSync(join(env.home, '.codex', 'hooks.json'), CLAUDE_SETTINGS)
    expect(setHook(env, 'codex', connection(), true)).toMatchObject({ ok: true })
    expect(readdirSync(join(env.supportDirectory, 'config-backups')).some((name) => name.startsWith('codex-hooks-'))).toBe(true)
    expect(hookState(env, 'codex', connection())).toBe('on')
    expect(setHook(env, 'codex', connection(), false)).toMatchObject({ ok: true })
    expect(readFileSync(join(env.home, '.codex', 'hooks.json'), 'utf8')).toBe(CLAUDE_SETTINGS)
    expect(hookState(env, 'codex', connection())).toBe('off')

    writeFileSync(join(env.home, '.codex', 'hooks.json'), '{ not json')
    expect(hookState(env, 'codex', connection())).toBe('unreadable')
    expect(setHook(env, 'codex', connection(), true)).toMatchObject({ ok: false })
    expect(readFileSync(join(env.home, '.codex', 'hooks.json'), 'utf8')).toBe('{ not json')
  })

  it('runs the hook command as the client would, and it exits 0 at once when Karto is not running', () => {
    const env = environment()
    const command = hookGroup(ID, env.endpointFile).hooks[0]!.command
    const started = Date.now()
    const out = execFileSync('/bin/sh', ['-c', command], { input: '{"session_id":"s1","cwd":"/tmp","hook_event_name":"SessionEnd"}', env: { PATH: '/usr/bin:/bin' } })
    expect(out.toString()).toBe('')
    expect(Date.now() - started).toBeLessThan(1500)
  })
})
