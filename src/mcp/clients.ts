import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { findNodeAtLocation, parse, parseTree, type ParseError } from 'jsonc-parser'
import { removeProperty, setProperty } from './json-edit'
import type { AgentClientCard, AgentClientKind, ClientState, McpConnection } from '../shared/agents'
import { isManualClient, CLIENT_LABEL } from '../shared/agents'
import { bridgeCommand, LEGACY_SERVER_NAMES, SERVER_NAME, shellLine } from './bridge'
import { hookState, isHookClient } from './hooks'

/**
 * Finding and connecting local AI apps. Finding only reads files and looks in /Applications. Connecting
 * adds exactly one `karto` entry: through the app's own CLI where it has one (Codex, Claude Code), or by a
 * minimal edit of its JSON config that leaves every other byte alone. Each change is preceded by a copy
 * of the config in Karto's data folder. An invalid config is never touched.
 */

export interface ClientEnvironment {
  home: string
  env: NodeJS.ProcessEnv
  supportDirectory: string
  endpointFile: string
  applications?: string
  run?: (command: string, args: string[], env: NodeJS.ProcessEnv) => Promise<{ code: number; stdout: string; stderr: string }>
  now?: () => Date
}

export interface ClientChange {
  ok: boolean
  message: string
}

const CHATGPT_CODEX = 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'

function apps(env: ClientEnvironment): string {
  return env.applications ?? '/Applications'
}

function codexHome(env: ClientEnvironment): string {
  return env.env.CODEX_HOME?.trim() || join(env.home, '.codex')
}

function claudeCodeConfig(env: ClientEnvironment): string {
  const dir = env.env.CLAUDE_CONFIG_DIR?.trim()
  return dir ? join(dir, '.claude.json') : join(env.home, '.claude.json')
}

function jsonConfigPath(env: ClientEnvironment, kind: 'claude-desktop' | 'cursor' | 'gemini'): string {
  if (kind === 'claude-desktop') return join(env.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  if (kind === 'cursor') return join(env.home, '.cursor', 'mcp.json')
  return join(env.home, '.gemini', 'settings.json')
}

function which(env: ClientEnvironment, name: string, extra: string[] = []): string | null {
  for (const directory of (env.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const candidate = join(directory, name)
    if (isFile(candidate)) return candidate
  }
  return extra.find(isFile) ?? null
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function codexCli(env: ClientEnvironment): string | null {
  // ChatGPT for Mac carries its own Codex CLI; a separate install is not needed.
  return which(env, 'codex', [join(apps(env), CHATGPT_CODEX), join(env.home, 'Applications', CHATGPT_CODEX)])
}

function claudeCli(env: ClientEnvironment): string | null {
  return which(env, 'claude', [join(env.home, '.local', 'bin', 'claude'), join(env.home, '.claude', 'local', 'claude')])
}

/** An entry under one of Karto's earlier names that Karto itself made: it carries a Karto connection id. */
const isOldKartoEntry = (env: ClientEnvironment, kind: AgentClientKind, name: string): boolean => typeof entryConnection(env, kind, name) === 'string'

/** The connection id Karto's entry carries, if the client has one, read from its config. */
function entryConnection(env: ClientEnvironment, kind: AgentClientKind, name: string = SERVER_NAME): string | null | undefined {
  if (kind === 'codex') {
    const file = join(codexHome(env), 'config.toml')
    if (!existsSync(file)) return undefined
    const text = readFileSync(file, 'utf8')
    const start = text.search(new RegExp(`^\\[mcp_servers\\.${name}\\]\\s*$`, 'm'))
    if (start < 0) return undefined
    const rest = text.slice(start + 1)
    const next = rest.search(new RegExp(`^\\[(?!mcp_servers\\.${name}[.\\]])`, 'm'))
    return connectionIdIn(next < 0 ? rest : rest.slice(0, next))
  }
  if (kind === 'claude-code') {
    const config = readJson(claudeCodeConfig(env))
    const entry = config.value?.mcpServers?.[name]
    return entry ? connectionIdIn(JSON.stringify(entry)) : undefined
  }
  // Claude on the web reaches Karto through the relay: there is no config file of its own to read.
  if (isManualClient(kind) || kind === 'claude-web') return undefined
  const config = readJson(jsonConfigPath(env, kind))
  const entry = config.value?.mcpServers?.[name]
  return entry ? connectionIdIn(JSON.stringify(entry)) : undefined
}

function connectionIdIn(text: string): string | null {
  return /(?:karto|bloom|flow)-mcp\W+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(text)?.[1] ?? null
}

function readJson(file: string): { exists: boolean; text: string; value: any; errors: ParseError[] } {
  if (!existsSync(file)) return { exists: false, text: '', value: null, errors: [] }
  const text = readFileSync(file, 'utf8')
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false })
  return { exists: true, text, value, errors }
}

export function detectClients(env: ClientEnvironment, connections: readonly McpConnection[]): AgentClientCard[] {
  const kinds: AgentClientKind[] = ['codex', 'claude-desktop', 'claude-code', 'cursor', 'gemini']
  return [...kinds.map((kind) => card(env, kind, connections)), grokBotCard(env, connections), otherCard(connections)]
}

function card(env: ClientEnvironment, kind: AgentClientKind, connections: readonly McpConnection[]): AgentClientCard {
  const entryId = entryConnection(env, kind)
  const connection = connections.find((item) => item.client === kind && item.id === entryId) ?? null
  const base = { kind, label: CLIENT_LABEL[kind], connection, configPreview: null as string | null, notes: [] as string[], hook: isHookClient(kind) && connection ? hookState(env, kind, connection) : null }
  const connected = (detail: string): AgentClientCard => ({ ...base, state: connection?.verifiedAt ? 'verified' : 'connected', detail: connection?.verifiedAt ? `${detail} A real call came through.` : `${detail} Not verified until the agent makes a call.`, canConnect: true })
  // An entry made while Karto was called Flow still works through the old folder's link; Connect renames it.
  const legacy = entryId === undefined && LEGACY_SERVER_NAMES.some((name) => isOldKartoEntry(env, kind, name))
  const stale = legacy ? ' An entry made under an earlier name of Karto is there; Connect replaces it with a “karto” one.' : entryId !== undefined && !connection ? ' A Karto entry from an earlier connection is there; Connect replaces it.' : ''
  if (kind === 'codex') {
    const chatgpt = existsSync(join(apps(env), 'ChatGPT.app'))
    const cli = codexCli(env)
    base.notes = ['ChatGPT for Mac sees local servers in its Work and Codex modes. Chat mode: not checked on this Mac yet.']
    base.configPreview = cli ? shellLine([cli, 'mcp', 'add', SERVER_NAME, '--', '/bin/sh', '-c', '<bridge>', 'karto-mcp', '<connection>', env.endpointFile]) : null
    if (connection) return connected('Karto is in ~/.codex/config.toml.')
    if (!cli && chatgpt) return { ...base, state: 'needs_update', detail: 'This ChatGPT app has no built-in Codex. Update ChatGPT for Mac, or install the Codex CLI.', canConnect: false }
    if (!cli) return { ...base, state: 'not_installed', detail: 'Neither ChatGPT for Mac nor the Codex CLI is installed.', canConnect: false }
    return { ...base, state: 'found', detail: `Karto will add itself to Codex’s settings with “codex mcp add”. ChatGPT for Mac and Codex share them.${stale}`, canConnect: true }
  }
  if (kind === 'claude-code') {
    const cli = claudeCli(env)
    base.configPreview = cli ? shellLine([cli, 'mcp', 'add', '--scope', 'user', SERVER_NAME, '--', '/bin/sh', '-c', '<bridge>', 'karto-mcp', '<connection>', env.endpointFile]) : null
    if (connection) return connected('Karto is in Claude Code’s user settings.')
    if (!cli) return { ...base, state: 'not_installed', detail: 'Claude Code is not installed.', canConnect: false }
    return { ...base, state: 'found', detail: `Karto will add itself to Claude Code for all your projects with “claude mcp add --scope user”.${stale}`, canConnect: true }
  }
  if (kind === 'grok-bot') return grokBotCard(env, connections)
  if (kind === 'other' || kind === 'claude-web') return otherCard(connections)
  const file = jsonConfigPath(env, kind)
  const installed = kind === 'claude-desktop'
    ? existsSync(join(apps(env), 'Claude.app'))
    : kind === 'cursor'
      ? existsSync(join(apps(env), 'Cursor.app')) || existsSync(dirname(file))
      : which(env, 'gemini') !== null || existsSync(dirname(file))
  base.configPreview = `"${SERVER_NAME}": ${JSON.stringify({ command: '/bin/sh', args: ['-c', '<bridge>', 'karto-mcp', '<connection>', env.endpointFile] })}`
  if (kind === 'claude-desktop') base.notes = ['Restart Claude after connecting so it loads Karto.']
  const config = readJson(file)
  if (config.exists && (config.errors.length > 0 || typeof config.value !== 'object' || config.value === null || Array.isArray(config.value))) {
    return { ...base, state: installed ? 'found' : 'not_installed', detail: `${file} is not valid JSON. Karto will not change it. Copy the config instead.`, canConnect: false }
  }
  if (connection) return connected(`Karto is in ${shortPath(env, file)}.`)
  if (!installed) return { ...base, state: 'not_installed', detail: `${CLIENT_LABEL[kind]} is not installed.`, canConnect: false }
  return { ...base, state: 'found', detail: `Karto will add one “karto” entry to ${shortPath(env, file)} and leave the rest as it is.${stale}`, canConnect: true }
}

/**
 * Grok Bot keeps its servers inside its own settings screen, in a store Karto has no documented way to write.
 * So the card hands over the config for the person to add there, like any other client, under its own name.
 */
function grokBotCard(env: ClientEnvironment, connections: readonly McpConnection[]): AgentClientCard {
  const connection = connections.find((item) => item.client === 'grok-bot') ?? null
  const installed = existsSync(join(apps(env), 'Grok Bot.app'))
  return {
    kind: 'grok-bot',
    label: CLIENT_LABEL['grok-bot'],
    state: connection ? (connection.verifiedAt ? 'verified' : 'connected') : installed ? 'found' : 'not_installed',
    detail: installed
      ? 'Grok Bot keeps its servers in its own settings, which Karto does not write. Show the config and add it in Grok Bot as a local server on this Mac.'
      : 'Grok Bot is not installed.',
    configPreview: null,
    connection,
    hook: null,
    notes: installed ? ['Not checked on this Mac yet: whether Grok Bot runs the server here or on its own computer, which cannot reach this Mac. Karto marks it Verified when a call arrives.'] : [],
    canConnect: installed,
  }
}

function otherCard(connections: readonly McpConnection[]): AgentClientCard {
  const connection = connections.find((item) => item.client === 'other') ?? null
  return {
    kind: 'other',
    label: CLIENT_LABEL.other,
    state: connection ? (connection.verifiedAt ? 'verified' : 'connected') : 'found',
    detail: 'For any other local app that runs MCP servers: copy the config and paste it in that app’s settings. Browser and phone apps cannot reach this Mac and are not connected.',
    configPreview: null,
    connection,
    hook: null,
    notes: [],
    canConnect: true,
  }
}

function shortPath(env: ClientEnvironment, file: string): string {
  return file.startsWith(env.home) ? `~${file.slice(env.home.length)}` : file
}

/** The full config to paste into a client by hand: JSON, a TOML section, and the CLI line. */
export function copyableConfig(connection: McpConnection, endpointFile: string): { json: string; toml: string; command: string } {
  const command = bridgeCommand(connection.id, endpointFile)
  const json = JSON.stringify({ mcpServers: { [SERVER_NAME]: command } }, null, 2)
  const toml = [`[mcp_servers.${SERVER_NAME}]`, `command = ${JSON.stringify(command.command)}`, `args = ${JSON.stringify(command.args)}`].join('\n')
  return { json, toml, command: shellLine([command.command, ...command.args]) }
}

export async function connectClient(env: ClientEnvironment, kind: AgentClientKind, connection: McpConnection): Promise<ClientChange> {
  const command = bridgeCommand(connection.id, env.endpointFile)
  if (kind === 'codex') {
    const cli = codexCli(env)
    if (!cli) return { ok: false, message: 'Codex was not found.' }
    backup(env, kind, join(codexHome(env), 'config.toml'))
    if (entryConnection(env, kind) !== undefined) await runCli(env, cli, ['mcp', 'remove', SERVER_NAME])
    for (const name of LEGACY_SERVER_NAMES) if (isOldKartoEntry(env, kind, name)) await runCli(env, cli, ['mcp', 'remove', name])
    const added = await runCli(env, cli, ['mcp', 'add', SERVER_NAME, '--', command.command, ...command.args])
    if (added.code !== 0) return { ok: false, message: `codex mcp add failed: ${(added.stderr || added.stdout).trim().slice(0, 400)}` }
    return entryConnection(env, kind) === connection.id ? { ok: true, message: 'Karto was added to Codex. ChatGPT for Mac and Codex pick it up in a new chat.' } : { ok: false, message: 'Codex did not save the entry. Copy the config instead.' }
  }
  if (kind === 'claude-code') {
    const cli = claudeCli(env)
    if (!cli) return { ok: false, message: 'Claude Code was not found.' }
    backup(env, kind, claudeCodeConfig(env))
    if (entryConnection(env, kind) !== undefined) await runCli(env, cli, ['mcp', 'remove', '--scope', 'user', SERVER_NAME])
    for (const name of LEGACY_SERVER_NAMES) if (isOldKartoEntry(env, kind, name)) await runCli(env, cli, ['mcp', 'remove', '--scope', 'user', name])
    const added = await runCli(env, cli, ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', command.command, ...command.args])
    if (added.code !== 0) return { ok: false, message: `claude mcp add failed: ${(added.stderr || added.stdout).trim().slice(0, 400)}` }
    return entryConnection(env, kind) === connection.id ? { ok: true, message: 'Karto was added to Claude Code. Start a new session to use it.' } : { ok: false, message: 'Claude Code did not save the entry. Copy the config instead.' }
  }
  if (isManualClient(kind)) return { ok: true, message: 'Copy the config into your app.' }
  if (kind === 'claude-web') return { ok: true, message: 'Claude on the web connects through Settings → Agents → Claude on the web and phone.' }
  return editJsonEntry(env, kind, command)
}

export async function disconnectClient(env: ClientEnvironment, kind: AgentClientKind): Promise<ClientChange> {
  const legacy = LEGACY_SERVER_NAMES.filter((name) => isOldKartoEntry(env, kind, name))
  if (entryConnection(env, kind) === undefined && legacy.length === 0) return { ok: true, message: 'Karto was not in this app’s settings.' }
  if (kind === 'codex' || kind === 'claude-code') {
    const cli = kind === 'codex' ? codexCli(env) : claudeCli(env)
    if (!cli) return { ok: false, message: `${CLIENT_LABEL[kind]} was not found, so Karto could not remove its entry.` }
    backup(env, kind, kind === 'codex' ? join(codexHome(env), 'config.toml') : claudeCodeConfig(env))
    for (const name of legacy) await runCli(env, cli, kind === 'codex' ? ['mcp', 'remove', name] : ['mcp', 'remove', '--scope', 'user', name])
    if (entryConnection(env, kind) === undefined) return { ok: true, message: `Karto was removed from ${CLIENT_LABEL[kind]}.` }
    const removed = await runCli(env, cli, kind === 'codex' ? ['mcp', 'remove', SERVER_NAME] : ['mcp', 'remove', '--scope', 'user', SERVER_NAME])
    if (removed.code !== 0) return { ok: false, message: `Removing Karto failed: ${(removed.stderr || removed.stdout).trim().slice(0, 400)}` }
    return { ok: true, message: `Karto was removed from ${CLIENT_LABEL[kind]}.` }
  }
  if (isManualClient(kind)) return { ok: true, message: 'Remove Karto from that app’s settings by hand.' }
  if (kind === 'claude-web') return { ok: true, message: 'Turn Claude on the web off in Karto.' }
  return editJsonEntry(env, kind, undefined)
}

function editJsonEntry(env: ClientEnvironment, kind: 'claude-desktop' | 'cursor' | 'gemini', value: unknown): ClientChange {
  const file = jsonConfigPath(env, kind)
  const config = readJson(file)
  if (config.exists && (config.errors.length > 0 || typeof config.value !== 'object' || config.value === null || Array.isArray(config.value))) {
    return { ok: false, message: `${shortPath(env, file)} is not valid JSON. Karto did not change it. Copy the config instead.` }
  }
  const text = config.exists ? config.text : '{}\n'
  // An entry Karto made under an earlier name goes whichever way: replaced by the new one, or removed with it.
  const next = setFlowEntry(LEGACY_SERVER_NAMES.filter((name) => isOldKartoEntry(env, kind, name)).reduce((current, name) => setFlowEntry(current, undefined, name), text), value)
  if (next === text) return { ok: true, message: 'Nothing to change.' }
  backup(env, kind, file)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.karto-${process.pid}.tmp`
  writeFileSync(temporary, next, { mode: config.exists ? statSync(file).mode & 0o777 : 0o600 })
  renameSync(temporary, file)
  if (value === undefined) return { ok: true, message: `Karto was removed from ${CLIENT_LABEL[kind]}.` }
  return { ok: true, message: kind === 'claude-desktop' ? 'Karto was added to Claude Desktop. Quit and reopen Claude to load it.' : `Karto was added to ${CLIENT_LABEL[kind]}.` }
}

/**
 * Adds, replaces, or removes mcpServers.karto by editing only the text of that one entry. A JSON library
 * that reformats the surrounding object would change bytes the user wrote; this does not. Removing an
 * entry Karto added cuts out exactly what was inserted, so the file goes back to its earlier bytes.
 */
export function setFlowEntry(text: string, value: unknown, name: string = SERVER_NAME): string {
  const root = parseTree(text)
  if (!root || root.type !== 'object') throw new Error('The config is not a JSON object.')
  const unit = /^([ \t]+)\S/m.exec(text)?.[1] ?? '  '
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const servers = findNodeAtLocation(root, ['mcpServers'])
  if (value === undefined) {
    if (!servers || servers.type !== 'object') return text
    const removed = removeProperty(text, servers, name)
    if (removed === text) return text
    // Karto created mcpServers for its entry when the file had none; an empty one goes too.
    const after = findNodeAtLocation(parseTree(removed)!, ['mcpServers'])
    return after && after.type === 'object' && (after.children ?? []).length === 0 ? removeProperty(removed, parseTree(removed)!, 'mcpServers') : removed
  }
  if (!servers) return setProperty(text, root, 'mcpServers', { [name]: value }, unit, eol)
  if (servers.type !== 'object') throw new Error('mcpServers is not an object.')
  return setProperty(text, servers, name, value, unit, eol)
}

function backup(env: ClientEnvironment, kind: AgentClientKind, file: string): void {
  if (!existsSync(file)) return
  const stamp = (env.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const directory = join(env.supportDirectory, 'config-backups')
  mkdirSync(directory, { recursive: true })
  copyFileSync(file, join(directory, `${kind}-${stamp}-${file.split('/').pop()}`))
}

function runCli(env: ClientEnvironment, command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  if (env.run) return env.run(command, args, env.env)
  return new Promise((resolve) => {
    execFile(command, args, { env: env.env, timeout: 30_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : 1) : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (error && code === 1 ? error.message : '') })
    })
  })
}

export function clientState(cards: readonly AgentClientCard[], kind: AgentClientKind): ClientState | null {
  return cards.find((item) => item.kind === kind)?.state ?? null
}
