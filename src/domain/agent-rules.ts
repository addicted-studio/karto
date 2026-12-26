import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withoutFlowBlock } from './agents-md'
import { RULES_FILE } from '../shared/agent-rules'

/**
 * The user's own rules for agents: one note, AGENTS.md at the top of the folder. Agents that open the folder
 * themselves read it by its name; apps connected through Karto get it from Karto. An agent can never change it
 * without the user (steersAgents).
 */
export { RULES_FILE }

/** Rules up to this long go to a connected app whole; longer ones are read from the note. Clients cut long instructions. */
export const RULES_INLINE_LIMIT = 900
/** karto_ping answers with the rules themselves up to this length. */
export const RULES_PING_LIMIT = 8000

/** The user's rules without Karto's own block; null when there are none. */
export function readRules(vaultRoot: string): string | null {
  let text: string
  try {
    text = readFileSync(join(vaultRoot, RULES_FILE), 'utf8')
  } catch {
    return null
  }
  const own = withoutFlowBlock(text).trim()
  return own.length > 0 ? own : null
}

/** Makes the note once. A file already there is the user's and is opened, never written over. */
export function createRules(vaultRoot: string, text: string): { ok: boolean; message: string | null } {
  // A section left empty at the end says nothing to an agent.
  const body = text.trim().replace(/\n+#{1,6} [^\n]*$/, '').trim()
  if (body.length === 0 || /^#{1,6} [^\n]*$/.test(body)) return { ok: false, message: 'Write at least one rule' }
  const file = join(vaultRoot, RULES_FILE)
  if (existsSync(file)) return { ok: false, message: `${RULES_FILE} is already in your folder. Open it to change the rules` }
  try {
    writeFileSync(file, `${body}\n`, { flag: 'wx' })
    return { ok: true, message: null }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'The rules could not be saved' }
  }
}
