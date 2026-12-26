import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { findNodeAtLocation, parse, parseTree, type Node, type ParseError } from 'jsonc-parser'
import { minimalUnifiedDiff } from '../domain/unified-diff'
import type { AgentClientKind, McpConnection } from '../shared/agents'
import { CLIENT_LABEL } from '../shared/agents'
import type { ClientChange, ClientEnvironment } from './clients'
import { appendElement, indentUnit, lineEnding, removeElement, removeProperty, replaceElement, setProperty } from './json-edit'
import { shellLine } from './bridge'

/**
 * A session-end hook for Codex and Claude Code. When a session ends, the client runs this one command,
 * which posts the event to Karto; Karto then writes a dated line to the journals of the helper's projects.
 * So "the session ended, and here is what it did through Karto" is a fact in the journal, not something
 * the model was asked to remember. Both clients read the same hooks shape: an event name, matcher
 * groups, command handlers. Codex: ~/.codex/hooks.json; Claude Code: ~/.claude/settings.json.
 *
 * The command must be quick: Codex gives SessionEnd hooks 1 s by default and at most 3 s, Claude Code
 * 1.5 s unless the hook asks for more. Karto asks for 3 s; curl gives up after 2.
 */

export type HookClientKind = 'codex' | 'claude-code'

export const HOOK_EVENT = 'SessionEnd'
const HOOK_MARK = 'flow-hook'
const HOOK_TIMEOUT_SECONDS = 3

export const HOOK_SCRIPT = `conn=$1
endpoint=$2
body=$(/bin/cat)
port=
token=
if [ -r "$endpoint" ]; then read -r port token < "$endpoint"; fi
[ -n "$port" ] && [ -n "$token" ] || exit 0
printf '%s' "$body" | /usr/bin/curl -q -s -o /dev/null --noproxy '*' --max-time 2 -H 'Content-Type: application/json' -H "Authorization: Bearer $token" -H "X-Karto-Connection: $conn" -H 'Expect:' --data-binary @- "http://127.0.0.1:$port/hook" || true
exit 0`

export function isHookClient(kind: AgentClientKind): kind is HookClientKind {
  return kind === 'codex' || kind === 'claude-code'
}

export function hookCommand(connectionId: string, endpointFile: string): string {
  return shellLine(['/bin/sh', '-c', HOOK_SCRIPT, HOOK_MARK, connectionId, endpointFile])
}

/** The one matcher group Karto adds under hooks.SessionEnd. */
export function hookGroup(connectionId: string, endpointFile: string): { hooks: Array<{ type: 'command'; command: string; timeout: number }> } {
  return { hooks: [{ type: 'command', command: hookCommand(connectionId, endpointFile), timeout: HOOK_TIMEOUT_SECONDS }] }
}

export function hookFile(env: ClientEnvironment, kind: HookClientKind): string {
  if (kind === 'codex') return join(env.env.CODEX_HOME ?? join(env.home, '.codex'), 'hooks.json')
  return join(env.env.CLAUDE_CONFIG_DIR ?? join(env.home, '.claude'), 'settings.json')
}

function isFlowGroup(node: Node): boolean {
  const hooks = findNodeAtLocation(node, ['hooks'])
  const first = hooks?.children?.[0]
  const command = first ? findNodeAtLocation(first, ['command']) : undefined
  return typeof command?.value === 'string' && command.value.includes(` ${HOOK_MARK} `)
}

/** The connection id Karto's hook in this text names, null when there is none, undefined when the text is unusable. */
export function hookConnectionIn(text: string): string | null | undefined {
  const root = parseTree(text)
  if (!root || root.type !== 'object') return undefined
  const groups = findNodeAtLocation(root, ['hooks', HOOK_EVENT])
  if (!groups) return null
  if (groups.type !== 'array') return undefined
  for (const group of groups.children ?? []) {
    if (!isFlowGroup(group)) continue
    const command = findNodeAtLocation(group, ['hooks', 0, 'command'])
    const match = /flow-hook ([0-9a-f-]{36}) /.exec(String(command?.value ?? ''))
    return match?.[1] ?? null
  }
  return null
}

/**
 * Adds, replaces, or removes Karto's SessionEnd group by editing only that span of the text. Other hooks,
 * other events, and everything else in the file stay byte for byte. Removing what Karto added gives back
 * the earlier bytes, including an empty "hooks" or "SessionEnd" Karto had to create.
 */
export function setHookEntry(text: string, value: ReturnType<typeof hookGroup> | undefined): string {
  const root = parseTree(text)
  if (!root || root.type !== 'object') throw new Error('The config is not a JSON object.')
  const unit = indentUnit(text)
  const eol = lineEnding(text)
  const hooks = findNodeAtLocation(root, ['hooks'])
  const groups = hooks ? findNodeAtLocation(hooks, [HOOK_EVENT]) : undefined
  const index = groups?.type === 'array' ? (groups.children ?? []).findIndex(isFlowGroup) : -1
  if (value === undefined) {
    if (!groups || groups.type !== 'array' || index < 0) return text
    let next = removeElement(text, groups, index)
    const again = parseTree(next)!
    const after = findNodeAtLocation(again, ['hooks', HOOK_EVENT])
    if (after && (after.children ?? []).length === 0) {
      next = removeProperty(next, findNodeAtLocation(again, ['hooks'])!, HOOK_EVENT)
      const hooksAfter = findNodeAtLocation(parseTree(next)!, ['hooks'])
      if (hooksAfter && (hooksAfter.children ?? []).length === 0) next = removeProperty(next, parseTree(next)!, 'hooks')
    }
    return next
  }
  if (!hooks) return setProperty(text, root, 'hooks', { [HOOK_EVENT]: [value] }, unit, eol)
  if (hooks.type !== 'object') throw new Error('"hooks" is not an object.')
  if (!groups) return setProperty(text, hooks, HOOK_EVENT, [value], unit, eol)
  if (groups.type !== 'array') throw new Error(`"hooks.${HOOK_EVENT}" is not an array.`)
  if (index >= 0) return replaceElement(text, groups.children![index]!, value, unit, eol)
  return appendElement(text, groups, value, unit, eol)
}

export type HookState = 'on' | 'off' | 'unreadable'

export function hookState(env: ClientEnvironment, kind: HookClientKind, connection: McpConnection | null): HookState {
  const file = hookFile(env, kind)
  if (!existsSync(file)) return 'off'
  const read = readJson(file)
  if (read.errors.length > 0 || !isObject(read.value)) return 'unreadable'
  const id = hookConnectionIn(read.text)
  if (id === undefined) return 'unreadable'
  return id !== null && connection !== null && id === connection.id ? 'on' : 'off'
}

export interface HookPreview {
  path: string
  diff: string
  /** What the client still needs from the user, such as Codex's trust step. */
  note: string
}

/** The exact change Karto would make, before making it. */
export function previewHook(env: ClientEnvironment, kind: HookClientKind, connection: McpConnection, on: boolean): HookPreview | { message: string } {
  const file = hookFile(env, kind)
  const read = readJson(file)
  if (read.exists && (read.errors.length > 0 || !isObject(read.value))) return { message: `${shortPath(env, file)} is not valid JSON. Karto did not change it.` }
  const before = read.exists ? read.text : '{}\n'
  let after: string
  try {
    after = setHookEntry(before, on ? hookGroup(connection.id, env.endpointFile) : undefined)
  } catch (error) {
    return { message: `${shortPath(env, file)}: ${error instanceof Error ? error.message : 'could not be changed.'}` }
  }
  return { path: shortPath(env, file), diff: minimalUnifiedDiff(shortPath(env, file), read.exists ? before : '', after), note: hookNote(kind, on) }
}

function hookNote(kind: HookClientKind, on: boolean): string {
  if (!on) return 'Karto removes only the group it added.'
  if (kind === 'codex') return 'Codex runs hooks from ~/.codex/hooks.json after you review and trust them once with /hooks in Codex. Until then the hook is listed but does not run.'
  return 'Claude Code picks the hook up in its next session. Karto writes a journal line only for projects that have a journal.'
}

export function setHook(env: ClientEnvironment, kind: HookClientKind, connection: McpConnection, on: boolean): ClientChange {
  const file = hookFile(env, kind)
  const read = readJson(file)
  if (read.exists && (read.errors.length > 0 || !isObject(read.value))) return { ok: false, message: `${shortPath(env, file)} is not valid JSON. Karto did not change it.` }
  const before = read.exists ? read.text : '{}\n'
  let after: string
  try {
    after = setHookEntry(before, on ? hookGroup(connection.id, env.endpointFile) : undefined)
  } catch (error) {
    return { ok: false, message: `${shortPath(env, file)}: ${error instanceof Error ? error.message : 'could not be changed.'}` }
  }
  if (after === before) return { ok: true, message: 'Nothing to change.' }
  if (read.exists) backup(env, kind, file)
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.flow-${process.pid}.tmp`
  writeFileSync(temporary, after, { mode: read.exists ? statSync(file).mode & 0o777 : 0o600 })
  renameSync(temporary, file)
  if (!on) return { ok: true, message: `Karto’s session-end hook was removed from ${CLIENT_LABEL[kind]}.` }
  return { ok: true, message: kind === 'codex' ? 'The hook is in ~/.codex/hooks.json. Review and trust it once with /hooks in Codex; then each session end is logged to the project journals.' : 'The hook is in Claude Code’s settings. From the next session on, each session end is logged to the project journals.' }
}

function readJson(file: string): { exists: boolean; text: string; value: unknown; errors: ParseError[] } {
  if (!existsSync(file)) return { exists: false, text: '', value: undefined, errors: [] }
  const text = readFileSync(file, 'utf8')
  const errors: ParseError[] = []
  const value = parse(text, errors, { allowTrailingComma: true }) as unknown
  return { exists: true, text, value, errors }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function shortPath(env: ClientEnvironment, file: string): string {
  return file.startsWith(`${env.home}/`) ? `~/${file.slice(env.home.length + 1)}` : file
}

function backup(env: ClientEnvironment, kind: HookClientKind, file: string): void {
  const stamp = (env.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const directory = join(env.supportDirectory, 'config-backups')
  mkdirSync(directory, { recursive: true })
  copyFileSync(file, join(directory, `${kind}-hooks-${stamp}-${file.split('/').pop()}`))
}
