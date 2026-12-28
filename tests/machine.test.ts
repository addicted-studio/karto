import { describe, expect, it } from 'vitest'
import { assemble, classify, cpuBusy, parseBootedSimulators, parseLsofCwd, parsePs, parseSessionTitle, projectFolder, sessionLabel, stoppable } from '../src/domain/machine'

const PS = `
  410     1  40.1  85136 /System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer
 6445  6444   9.5 325120 /Users/me/Library/Application Support/Claude/claude-code/2.1.317/91184d3d9ba3/claude.app/Contents/MacOS/claude --output-format stream-json
 6444  1     0.0   1000 /Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- /Users/me/Library/Application Support/Claude/claude-code/2.1.317/claude
 2261  1     1.0   9000 /Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper --type=utility
 7001  1     3.0  20000 /Users/me/Library/Application Support/Claude/claude-code/2.1.317/91184d3d9ba3/claude.app/Contents/MacOS/claude
16895  1     0.2  50000 /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex app-server --stdio
 8001  6445 95.0 600000 /Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild -project /Users/me/Develop/Atlas/.worktrees/invite/Atlas.xcodeproj -scheme Atlas -derivedDataPath /Users/me/Library/Developer/Xcode/DerivedData/x
 3429  1    12.0 900000 /Users/me/.gradle/jdks/jdk-21/Contents/Home/bin/java -cp /Users/me/.gradle/wrapper/dists/gradle-8.9/lib/gradle-launcher-8.9.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.9
 3430  7001  2.0  80000 /Users/me/.gradle/jdks/jdk-21/Contents/Home/bin/java -classpath /Users/me/Develop/Atlas/android/gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain assembleDebug
60097 1    12.8 2019840 /Users/me/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64-headless -avd Pixel_8 -no-window
 9100  1     5.0 100000 /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/AAAAAAAA-1111-2222-3333-444444444444/data/var/run/launchd_bootstrap.plist
 9101  1     4.0 100000 /Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/Resources/launchd_sim /Users/me/Library/Developer/CoreSimulator/Devices/BBBBBBBB-1111-2222-3333-444444444444/data/var/run/launchd_bootstrap.plist
 9200  1     1.0  50000 /Applications/World of Warcraft/_retail_/World of Warcraft.app/Contents/MacOS/World of Warcraft
 9300  1     0.5  30000 /Applications/Battle.net.app/Contents/MacOS/Battle.net
 9400  1     7.0  40000 /usr/local/bin/node /Users/me/Develop/karto/node_modules/.bin/vitest run
`

describe('the machine', () => {
  it('reads ps and tells agents, builds, emulators, simulators and games apart', () => {
    const seen = parsePs(PS).map(classify).filter((process): process is NonNullable<typeof process> => process !== null)
    expect(seen.map((process) => `${process.pid} ${process.kind} ${process.name}`)).toEqual([
      '6445 agent Claude Code',
      '7001 agent Claude Code',
      '16895 agent Codex',
      '8001 build xcodebuild',
      '3429 gradle Gradle daemon',
      '3430 build gradle',
      '60097 emulator Android emulator',
      '9100 simulator iOS simulator',
      '9101 simulator iOS simulator',
      '9200 game World of Warcraft',
      '9300 game Battle.net',
      '9400 build vitest',
    ])
    expect(seen.find((process) => process.pid === 8001)?.folder).toBe('/Users/me/Develop/Atlas/.worktrees/invite/Atlas.xcodeproj')
    expect(seen.find((process) => process.pid === 3430)?.folder).toBe('/Users/me/Develop/Atlas/android/gradle/wrapper/gradle-wrapper.jar')
    expect(seen.find((process) => process.pid === 60097)?.folder).toBe('Pixel_8')
    expect(seen.find((process) => process.pid === 9100)?.folder).toBe('AAAAAAAA-1111-2222-3333-444444444444')
    expect(seen.find((process) => process.pid === 8001)?.memoryMb).toBe(586)
    expect(projectFolder('/usr/bin/x -derivedDataPath /Users/me/Library/Developer/Xcode/DerivedData/x')).toBeNull()
  })

  it('gives each session what runs in its folder, by path or by the simulator’s name, and leaves the rest loose', () => {
    const seen = parsePs(PS).map(classify).filter((process): process is NonNullable<typeof process> => process !== null)
    const cwd = parseLsofCwd('p6445\nfcwd\nn/Users/me/Develop/Atlas/.worktrees/invite\np7001\nfcwd\nn/Users/me/Develop/Atlas\np16895\nfcwd\nn/Users/me/Develop/karto\n')
    expect(cwd).toEqual({ 6445: '/Users/me/Develop/Atlas/.worktrees/invite', 7001: '/Users/me/Develop/Atlas', 16895: '/Users/me/Develop/karto' })
    // A session in the home folder would otherwise own every build on the Mac.
    const home = assemble(seen, { ...cwd, 7001: '/Users/me' }, [], { busy: 0, cores: 1 }, null, 1)
    expect(home.sessions.find((session) => session.pid === 7001)?.work).toEqual([])
    expect(home.loose.map((process) => process.name)).toContain('gradle')
    const sims = parseBootedSimulators(JSON.stringify({ devices: { 'ios-18': [{ udid: 'AAAAAAAA-1111-2222-3333-444444444444', name: 'Atlas invite', state: 'Booted' }, { udid: 'CCCC', name: 'Off', state: 'Shutdown' }], 'ios-17': [{ udid: 'BBBBBBBB-1111-2222-3333-444444444444', name: 'iPhone 16', state: 'Booted' }] } }))
    expect(sims.map((sim) => sim.name)).toEqual(['Atlas invite', 'iPhone 16'])
    const snapshot = assemble(seen, cwd, sims, { busy: 42, cores: 10 }, { freeBytes: 1, totalBytes: 2 }, 1000)
    expect(snapshot.sessions.map((session) => `${session.agent} ${session.folder} [${session.work.map((work) => work.name).join(', ')}]`)).toEqual([
      'Claude Code /Users/me/Develop/Atlas/.worktrees/invite [xcodebuild, Atlas invite]',
      'Claude Code /Users/me/Develop/Atlas [gradle]',
      'Codex /Users/me/Develop/karto [vitest]',
    ])
    expect(snapshot.loose.map((process) => process.name)).toEqual(['Android emulator', 'Gradle daemon', 'iPhone 16'])
    expect(snapshot.game).toBe('World of Warcraft')
    expect(snapshot.simulators).toEqual(['Atlas invite', 'iPhone 16'])
    expect(stoppable(snapshot).map((process) => process.pid).sort()).toEqual([3430, 60097, 8001, 9400].sort())
  })

  it('calls a session by its chat, then by its project, and never by a system folder', () => {
    expect(parseSessionTitle(JSON.stringify({ pid: 7, name: ' Plan the\n trip ' }), 7)).toBe('Plan the trip')
    expect(parseSessionTitle(JSON.stringify({ pid: 7, name: 'develop-10', nameSource: 'derived' }), 7)).toBeNull()
    expect(parseSessionTitle(JSON.stringify({ pid: 8, name: 'Another process' }), 7)).toBeNull()
    expect(parseSessionTitle('{"pid":7,', 7)).toBeNull()
    expect(parseSessionTitle('null', 7)).toBeNull()
    const label = (title: string | null, folder: string | null) => sessionLabel({ agent: 'Codex', title, folder })
    expect(label('Plan the trip', '/Users/me/Develop')).toBe('Plan the trip')
    expect(label(null, '/Users/me/Develop/site')).toBe('Codex in site')
    expect(label(null, '/private/var/folders/xq/7xvfm5nn4c79b6w_lxh7sn4m0000gn/T')).toBe('Codex')
    expect(label(null, '/Users/me')).toBe('Codex')
    expect(label(null, '/')).toBe('Codex')
    expect(label(null, null)).toBe('Codex')
    const [seen] = parsePs('7001 1 3.0 20000 /usr/local/bin/claude').map(classify)
    expect(assemble([seen!], {}, [], { busy: 0, cores: 1 }, null, 1, { 7001: 'Plan the trip' }).sessions[0]?.title).toBe('Plan the trip')
  })

  it('measures the processor between two samples', () => {
    const before = [{ times: { user: 100, nice: 0, sys: 50, idle: 850, irq: 0 } }, { times: { user: 0, nice: 0, sys: 0, idle: 1000, irq: 0 } }]
    const after = [{ times: { user: 400, nice: 0, sys: 150, idle: 1450, irq: 0 } }, { times: { user: 500, nice: 0, sys: 0, idle: 1500, irq: 0 } }]
    expect(cpuBusy(before, after)).toBe(45)
    expect(cpuBusy([], after)).toBeGreaterThan(0)
    expect(cpuBusy(after, after)).toBe(0)
  })
})
