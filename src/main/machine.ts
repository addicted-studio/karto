/**
 * Gathers what `src/domain/machine.ts` reads: `ps` for the processes, `lsof` for the agents' folders,
 * Claude Code's own list of running sessions for the names of their chats,
 * `simctl` for booted simulators (every thirty seconds, it is slow), `os.cpus()` for the processor and
 * `statfs` for the disk. One sample takes well under a second and runs only while the panel asks.
 */
import { execFile } from 'node:child_process'
import { readFile, statfs } from 'node:fs/promises'
import { cpus, homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assemble, classify, cpuBusy, parseBootedSimulators, parseLsofCwd, parsePs, parseSessionTitle, stoppable, type MachineSnapshot } from '../domain/machine'

const run = promisify(execFile)

let previousCpus = cpus()
let simulatorsAt = 0
let simulators: Array<{ udid: string; name: string }> = []

export async function sampleMachine(diskPath: string): Promise<MachineSnapshot> {
  const at = Date.now()
  let message: string | null = null
  let processes: ReturnType<typeof classify>[] = []
  try {
    const ps = await run('ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,args='], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 })
    processes = parsePs(ps.stdout).map(classify)
  } catch (error) {
    message = `ps failed: ${error instanceof Error ? error.message : String(error)}`
  }
  const seen = processes.filter((process): process is NonNullable<typeof process> => process !== null)
  const agentPids = seen.filter((process) => process.kind === 'agent').map((process) => process.pid)
  let cwdByPid: Record<number, string> = {}
  if (agentPids.length > 0) {
    try {
      const lsof = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', agentPids.join(',')], { maxBuffer: 4 * 1024 * 1024, timeout: 10_000 })
      cwdByPid = parseLsofCwd(lsof.stdout)
    } catch (error) {
      // lsof exits 1 when one of the pids is gone; what it printed is still good.
      const stdout = (error as { stdout?: string }).stdout
      if (typeof stdout === 'string') cwdByPid = parseLsofCwd(stdout)
    }
  }
  if (at - simulatorsAt > 30_000) {
    simulatorsAt = at
    try {
      const list = await run('xcrun', ['simctl', 'list', '-j', 'devices', 'booted'], { maxBuffer: 4 * 1024 * 1024, timeout: 10_000 })
      simulators = parseBootedSimulators(list.stdout)
    } catch {
      simulators = []
    }
  }
  const nowCpus = cpus()
  const cpu = { busy: cpuBusy(previousCpus, nowCpus), cores: nowCpus.length }
  previousCpus = nowCpus
  let disk: MachineSnapshot['disk'] = null
  try {
    const stat = await statfs(diskPath)
    disk = { freeBytes: Number(stat.bavail) * Number(stat.bsize), totalBytes: Number(stat.blocks) * Number(stat.bsize) }
  } catch {
    disk = null
  }
  const snapshot = assemble(seen, cwdByPid, simulators, cpu, disk, at, await chatTitles(seen))
  return { ...snapshot, message }
}

/** The names of the chats behind Claude Code's processes; a session without a file or a name is left out. */
async function chatTitles(seen: ReadonlyArray<{ pid: number; name: string }>): Promise<Record<number, string>> {
  const titles: Record<number, string> = {}
  await Promise.all(seen.filter((process) => process.name === 'Claude Code').map(async ({ pid }) => {
    const text = await readFile(join(homedir(), '.claude', 'sessions', `${pid}.json`), 'utf8').catch(() => null)
    const title = text ? parseSessionTitle(text, pid) : null
    if (title) titles[pid] = title
  }))
  return titles
}

export interface StopResult {
  ok: boolean
  stopped: number
  simulatorsShutDown: boolean
  message: string | null
}

/** Ends the builds and emulators the snapshot lists, gently, and shuts every simulator down. */
export async function stopBuilds(diskPath: string): Promise<StopResult> {
  const snapshot = await sampleMachine(diskPath)
  let stopped = 0
  for (const entry of stoppable(snapshot)) {
    try {
      process.kill(entry.pid, 'SIGTERM')
      stopped += 1
    } catch {
      // Already gone, or not ours to stop.
    }
  }
  let simulatorsShutDown = false
  if (snapshot.simulators.length > 0) {
    try {
      await run('xcrun', ['simctl', 'shutdown', 'all'], { timeout: 30_000 })
      simulatorsShutDown = true
    } catch {
      simulatorsShutDown = false
    }
  }
  simulatorsAt = 0
  return { ok: true, stopped, simulatorsShutDown, message: null }
}
