/**
 * What the Mac is doing, for the panel beside the chat: the processor, the disk, which agent sessions run
 * and what each one has set going (builds, simulators, an emulator), and whether a game is on. Pure: the
 * main process gathers `ps`, `lsof`, `simctl` and the disk, this file reads them.
 */

export type ProcessKind = 'agent' | 'build' | 'gradle' | 'emulator' | 'simulator' | 'game'

export interface RawProcess {
  pid: number
  ppid: number
  cpu: number
  /** Resident set, in kilobytes as ps gives it. */
  rss: number
  args: string
}

export interface SeenProcess {
  pid: number
  ppid: number
  kind: ProcessKind
  /** "Claude Code", "Codex", "xcodebuild", "Gradle daemon", "World of Warcraft"… */
  name: string
  cpu: number
  memoryMb: number
  /** The folder the process belongs to: an agent's working folder, a build's project, when known. */
  folder: string | null
  args: string
}

export interface MachineSession {
  pid: number
  agent: 'Claude Code' | 'Codex'
  /** The name of its chat, when the agent keeps one. */
  title: string | null
  folder: string | null
  cpu: number
  memoryMb: number
  /** Builds, emulators and simulators that belong to this session's folder. */
  work: SeenProcess[]
}

export interface MachineSnapshot {
  at: number
  cpu: { busy: number; cores: number }
  disk: { freeBytes: number; totalBytes: number } | null
  sessions: MachineSession[]
  /** Builds, emulators and simulators that no session claims (a Gradle daemon is shared by design). */
  loose: SeenProcess[]
  /** Booted iOS simulators by name. */
  simulators: string[]
  game: string | null
  message: string | null
}

/** `ps -axo pid=,ppid=,pcpu=,rss=,args=` as records. */
export function parsePs(text: string): RawProcess[] {
  const out: RawProcess[] = []
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!match) continue
    out.push({ pid: Number(match[1]), ppid: Number(match[2]), cpu: Number(match[3]), rss: Number(match[4]), args: match[5]!.trim() })
  }
  return out
}

const GAMES: Array<[RegExp, string]> = [
  [/World of Warcraft\.app|\/Wow(Classic)?\.app|\/Wow(Classic)?(T)?\s/i, 'World of Warcraft'],
  [/Battle\.net\.app\/Contents\/MacOS\/Battle\.net\b/i, 'Battle.net'],
  [/Steam\.app\/Contents\/MacOS\/steam_osx/i, 'Steam'],
]

/** Which processes matter and what they are; everything else is left out. */
export function classify(raw: RawProcess): SeenProcess | null {
  const args = raw.args
  const base = { pid: raw.pid, ppid: raw.ppid, cpu: raw.cpu, memoryMb: Math.round(raw.rss / 1024), args, folder: null }
  for (const [pattern, name] of GAMES) if (pattern.test(args)) return { ...base, kind: 'game', name }
  if (/\/claude-code\/[^ ]*\/claude(\s|$)|(^|\/)claude(\s|$)/.test(args) && !/Claude Helper|disclaimer|--type=/.test(args)) return { ...base, kind: 'agent', name: 'Claude Code' }
  if (/\/codex-cli\/[^ ]*\/codex(\s|$)|(^|\/)codex(\s|$)/.test(args) && !/--type=/.test(args)) return { ...base, kind: 'agent', name: 'Codex' }
  if (/(^|\/)xcodebuild(\s|$)/.test(args)) return { ...base, kind: 'build', name: 'xcodebuild', folder: projectFolder(args) }
  if (/(^|\/)swift-build(\s|$)|(^|\/)swift build(\s|$)|(^|\/)swift-frontend(\s|$)/.test(args)) return { ...base, kind: 'build', name: 'swift build', folder: projectFolder(args) }
  if (/(^|\/)xcrun(\s|$)|(^|\/)clang(\+\+)?(\s|$)|(^|\/)ld(\s|$)/.test(args)) return null
  if (/GradleDaemon|gradle-launcher|org\.gradle\.launcher\.daemon/.test(args)) return { ...base, kind: 'gradle', name: 'Gradle daemon' }
  if (/GradleWrapperMain|gradlew(\s|$)|org\.gradle\.wrapper/.test(args)) return { ...base, kind: 'build', name: 'gradle', folder: projectFolder(args) }
  if (/qemu-system-\w+(-headless)?(\s|$)/.test(args)) return { ...base, kind: 'emulator', name: 'Android emulator', folder: avdName(args) }
  if (/\/Simulator\.app\/Contents\/MacOS\/Simulator(\s|$)/.test(args)) return { ...base, kind: 'simulator', name: 'Simulator' }
  if (/\/CoreSimulator\.framework\/.*\/launchd_sim(\s|$)/.test(args)) return { ...base, kind: 'simulator', name: 'iOS simulator', folder: simulatorUdid(args) }
  if (/(^|\/)node(\s|$).*\b(vite|electron-vite|tsc|vitest|jest|webpack|next build)\b/.test(args)) return { ...base, kind: 'build', name: nodeToolName(args), folder: projectFolder(args) }
  return null
}

function nodeToolName(args: string): string {
  const match = /\b(electron-vite|vite|tsc|vitest|jest|webpack|next build)\b/.exec(args)
  return match ? match[1]! : 'node'
}

/** The first absolute path in the arguments that lives under a home folder: the project a build is for. */
export function projectFolder(args: string): string | null {
  const paths = args.match(/(?:^|\s|=)(\/Users\/[^\s'"]+)/g) ?? []
  for (const hit of paths) {
    const path = hit.replace(/^[\s=]/, '')
    if (/\/(DerivedData|Library|\.gradle|\.nvm)\//.test(path)) continue
    // A tool run from a project's node_modules belongs to that project.
    const modules = path.indexOf('/node_modules/')
    return modules > 0 ? path.slice(0, modules) : path
  }
  return null
}

function avdName(args: string): string | null {
  const match = /-avd\s+([^\s]+)/.exec(args) ?? /avd\/([^/\s]+)\.avd/.exec(args)
  return match ? match[1]! : null
}

function simulatorUdid(args: string): string | null {
  const match = /Devices\/([0-9A-F-]{36})/i.exec(args)
  return match ? match[1]! : null
}

/**
 * The picture: agents with their folders, and every build, emulator or simulator given to the agent whose
 * folder contains it. A build's project path is matched to the longest agent folder that is a prefix of it;
 * a simulator is matched by the name an agent gave it ("Atlas <task>"), when the names say so.
 */
export function assemble(
  processes: readonly SeenProcess[],
  cwdByPid: Readonly<Record<number, string>>,
  simulators: ReadonlyArray<{ udid: string; name: string }>,
  cpu: MachineSnapshot['cpu'],
  disk: MachineSnapshot['disk'],
  at: number,
  titleByPid: Readonly<Record<number, string>> = {},
): MachineSnapshot {
  const sessions: MachineSession[] = processes
    .filter((process) => process.kind === 'agent')
    .map((process) => ({ pid: process.pid, agent: process.name as MachineSession['agent'], title: titleByPid[process.pid] ?? null, folder: cwdByPid[process.pid] ?? null, cpu: process.cpu, memoryMb: process.memoryMb, work: [] }))
    .sort((left, right) => right.cpu - left.cpu)
  // A session sitting in the home folder or above claims nothing: everything is under it.
  const byFolder = [...sessions].filter((session) => session.folder && session.folder.split('/').filter(Boolean).length >= 3).sort((left, right) => (right.folder?.length ?? 0) - (left.folder?.length ?? 0))
  const claim = (folder: string | null): MachineSession | null => {
    if (!folder) return null
    return byFolder.find((session) => folder === session.folder || folder.startsWith(`${session.folder}/`)) ?? null
  }
  const loose: SeenProcess[] = []
  let game: string | null = null
  for (const process of processes) {
    if (process.kind === 'agent') continue
    if (process.kind === 'game') {
      game = game ?? process.name
      continue
    }
    let named = process
    if (process.kind === 'simulator' && process.folder) {
      const device = simulators.find((entry) => entry.udid.toLowerCase() === process.folder!.toLowerCase())
      if (device) named = { ...process, name: device.name, folder: null }
    }
    const owner = claim(process.folder) ?? ownerBySimulatorName(named, sessions)
    if (owner) owner.work.push(named)
    else loose.push(named)
  }
  for (const session of sessions) session.work.sort((left, right) => right.cpu - left.cpu)
  loose.sort((left, right) => right.cpu - left.cpu)
  return { at, cpu, disk, sessions, loose, simulators: simulators.map((entry) => entry.name), game, message: null }
}

/**
 * The chat's name in the file Claude Code keeps for a running session (`~/.claude/sessions/<pid>.json`).
 * A derived name ("develop-10") is made from the folder and says nothing, so it does not count.
 */
export function parseSessionTitle(json: string, pid: number): string | null {
  try {
    const entry = JSON.parse(json) as { pid?: unknown; name?: unknown; nameSource?: unknown } | null
    if (!entry || entry.pid !== pid || entry.nameSource === 'derived' || typeof entry.name !== 'string') return null
    return entry.name.replace(/\s+/g, ' ').trim().slice(0, 200) || null
  } catch {
    return null
  }
}

/** What a person calls a session: its chat's name, else the app and the project's folder, else the app alone. */
export function sessionLabel(session: Pick<MachineSession, 'agent' | 'title' | 'folder'>): string {
  if (session.title) return session.title
  const folder = session.folder ?? ''
  const parts = folder.split('/').filter(Boolean)
  // A temporary folder or the home folder is no project.
  if (parts.length === 0 || /^(\/private)?\/(tmp|var)(\/|$)/.test(folder) || (parts[0] === 'Users' && parts.length < 3)) return session.agent
  return `${session.agent} in ${parts[parts.length - 1]}`
}

/** A simulator named after a folder's project, "Atlas <task>", belongs to the session in a folder of that name. */
function ownerBySimulatorName(process: SeenProcess, sessions: readonly MachineSession[]): MachineSession | null {
  if (process.kind !== 'simulator') return null
  const name = process.name.toLowerCase()
  for (const session of sessions) {
    const leaf = session.folder?.split('/').filter(Boolean).pop()?.toLowerCase()
    if (leaf && leaf.length >= 3 && name.includes(leaf)) return session
  }
  return null
}

/** `lsof -a -d cwd -Fpn -p 1,2,3` → pid → folder. */
export function parseLsofCwd(text: string): Record<number, string> {
  const out: Record<number, string> = {}
  let pid: number | null = null
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && pid !== null) out[pid] = line.slice(1)
  }
  return out
}

/** `xcrun simctl list -j devices booted` → booted devices. */
export function parseBootedSimulators(json: string): Array<{ udid: string; name: string }> {
  try {
    const parsed = JSON.parse(json) as { devices?: Record<string, Array<{ udid?: string; name?: string; state?: string }>> }
    const out: Array<{ udid: string; name: string }> = []
    for (const list of Object.values(parsed.devices ?? {})) {
      for (const device of list) if (device.udid && device.name && (device.state ?? 'Booted') === 'Booted') out.push({ udid: device.udid, name: device.name })
    }
    return out
  } catch {
    return []
  }
}

/** Processor busy share between two `os.cpus()` samples, 0–100. */
export function cpuBusy(before: ReadonlyArray<{ times: Record<string, number> }>, after: ReadonlyArray<{ times: Record<string, number> }>): number {
  let idle = 0
  let total = 0
  for (let index = 0; index < after.length; index += 1) {
    const now = after[index]!.times
    const then = before[index]?.times ?? {}
    for (const key of Object.keys(now)) {
      const delta = (now[key] ?? 0) - (then[key] ?? 0)
      total += delta
      if (key === 'idle') idle += delta
    }
  }
  if (total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round(((total - idle) / total) * 100)))
}

/** The processes "Stop builds" ends: builds and emulators of every session, and the loose ones. Never agents, games or the Gradle daemon. */
export function stoppable(snapshot: MachineSnapshot): SeenProcess[] {
  const all = [...snapshot.sessions.flatMap((session) => session.work), ...snapshot.loose]
  return all.filter((process) => process.kind === 'build' || process.kind === 'emulator')
}
