/** Local AI apps Karto knows how to connect to its MCP server. */
export const AGENT_CLIENT_KINDS = ['codex', 'claude-desktop', 'claude-code', 'cursor', 'gemini', 'grok-bot', 'claude-web', 'other'] as const

/** Clients whose settings Karto does not write: the person pastes the config there. */
export function isManualClient(kind: AgentClientKind): kind is 'grok-bot' | 'other' {
  return kind === 'grok-bot' || kind === 'other'
}

export type AgentClientKind = (typeof AGENT_CLIENT_KINDS)[number]

export function isAgentClientKind(value: unknown): value is AgentClientKind {
  return typeof value === 'string' && (AGENT_CLIENT_KINDS as readonly string[]).includes(value)
}

export interface McpConnection {
  id: string
  client: AgentClientKind
  helperId: string
  vaultId: string
  createdAt: string
  lastCallAt: string | null
  /** Set by the first real call from this connection, never by Karto writing the config. */
  verifiedAt: string | null
  /** The last session end the client's hook reported; the next journal line covers the calls since. */
  lastHookAt: string | null
}

/** What the Agents screen shows for one client. */
export type ClientState = 'not_installed' | 'needs_update' | 'found' | 'connected' | 'verified'

export interface AgentClientCard {
  kind: AgentClientKind
  label: string
  state: ClientState
  /** Plain words: what Connect would change, or why it cannot. */
  detail: string
  /** The exact config line Karto would add, shown on request. */
  configPreview: string | null
  connection: McpConnection | null
  /** Notes from checks on a real Mac, such as which ChatGPT modes see local servers. */
  notes: string[]
  canConnect: boolean
  /** The session-end hook: on, off, or the hooks file could not be read. Null for clients without hooks. */
  hook: 'on' | 'off' | 'unreadable' | null
}

export interface AgentActionRow {
  at: string
  helperName: string
  client: string
  tool: string
  target: string | null
  outcome: 'ok' | 'refused' | 'error'
  detail: string | null
}

export const CLIENT_LABEL: Record<AgentClientKind, string> = {
  codex: 'ChatGPT and Codex',
  'claude-desktop': 'Claude Desktop',
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  gemini: 'Gemini CLI',
  'grok-bot': 'Grok Bot',
  'claude-web': 'Claude on the web and phone',
  other: 'Other client',
}
