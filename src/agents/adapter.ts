import type { AgentCapabilities } from './capabilities'
import type { ConnectionKind } from '../shared/helpers'
import { UNVERIFIED_CAPABILITIES } from './capabilities'

/**
 * A connection is a way to reach a model, not a person.
 * Codex and Claude run on this Mac. Grok hands a task to an existing Grok Bot
 * and cannot be watched, so its flags stay false.
 */
export interface AgentConnection {
  kind: ConnectionKind
  label: string
  startable: boolean
  unavailableReason: string | null
  /** Flags stay false until a real session produces the behavior. */
  capabilities: AgentCapabilities
}

export const AGENT_CONNECTIONS: Record<ConnectionKind, AgentConnection> = {
  codex: {
    kind: 'codex',
    label: 'Codex',
    startable: true,
    unavailableReason: null,
    capabilities: UNVERIFIED_CAPABILITIES,
  },
  claude: {
    kind: 'claude',
    label: 'Claude',
    // Runs through the Claude Agent SDK with the user's own API key. A Claude.ai sign-in is never used.
    startable: true,
    unavailableReason: null,
    capabilities: UNVERIFIED_CAPABILITIES,
  },
  grok: {
    kind: 'grok',
    label: 'Grok',
    // Sends to one existing Grok Bot through a routine webhook. Grok confirms the start only; the result is attached by hand.
    startable: true,
    unavailableReason: null,
    capabilities: UNVERIFIED_CAPABILITIES,
  },
}

export function connectionOf(kind: ConnectionKind): AgentConnection {
  return AGENT_CONNECTIONS[kind]
}
