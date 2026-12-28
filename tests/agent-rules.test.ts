import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRules, readRules, RULES_PING_LIMIT } from '../src/domain/agent-rules'
import { FLOW_BEGIN, FLOW_END } from '../src/domain/agents-md'
import { createVaultController } from '../src/main/vault-controller'
import { STARTER_RULES, withAbout } from '../src/shared/agent-rules'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), 'karto-rules-'))
  roots.push(root)
  return root
}

describe('the user’s rules for agents', () => {
  it('saves the starter rules, short enough for karto_ping to carry, and reads them back', () => {
    const root = folder()
    expect(readRules(root)).toBeNull()
    expect(createRules(root, withAbout(STARTER_RULES, ' '))).toEqual({ ok: true, message: null })
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toContain('## About me')
    expect(readRules(root)).toContain('- Answer in my language')
    expect(STARTER_RULES.length).toBeLessThan(RULES_PING_LIMIT - 2000)
  })

  it('keeps a filled About me, refuses nothing but headings, and never writes over a file', () => {
    const root = folder()
    expect(createRules(root, '  \n').ok).toBe(false)
    expect(createRules(root, '# Rules for agents\n\n## About me\n').ok).toBe(false)
    expect(createRules(root, withAbout(STARTER_RULES, 'I run a small studio')).ok).toBe(true)
    expect(readRules(root)).toContain('## About me\n\nI run a small studio')
    expect(createRules(root, '- Other').ok).toBe(false)
    expect(readRules(root)).not.toContain('Other')
  })

  it('does not take Karto’s own block for rules', () => {
    const root = folder()
    writeFileSync(join(root, 'AGENTS.md'), `${FLOW_BEGIN}\nblock\n${FLOW_END}\n`)
    expect(readRules(root)).toBeNull()
  })
})

describe('Start fresh', () => {
  it('makes a Karto folder in the home folder and opens it, and opens the one already there', async () => {
    const home = folder()
    const controller = createVaultController({ settingsDirectory: join(home, 'support'), pickDirectory: async () => null, homeDirectory: home })
    const made = await controller.startVault()
    expect(made.session).toMatchObject({ state: 'ready', path: join(home, 'Karto') })
    mkdirSync(join(home, 'Karto', 'Mine'))
    expect((await controller.startVault()).notice).toContain('already there')
  })
})
