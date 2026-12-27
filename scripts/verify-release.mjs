import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { arch, platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { notarizeDmg } from './notarize-dmg.mjs'

/**
 * Apple Silicon release check for Karto.
 * Builds the arm64 .app, .dmg, and .zip, runs the packaged smoke, and prints ok or fail.
 * Signing and notarization stay off unless FLOW_MAC_SIGN / FLOW_MAC_NOTARIZE are set.
 * This script refuses to package on anything other than darwin arm64.
 */

const machine = `${platform()} ${arch()}`
if (platform() !== 'darwin' || arch() !== 'arm64') {
  fail(`verify:release builds the arm64 app on an Apple Silicon Mac. This machine is ${machine}.`)
}

const sign = process.env.FLOW_MAC_SIGN === '1'
const notarize = process.env.FLOW_MAC_NOTARIZE === '1'
if (sign && !process.env.CSC_NAME) {
  fail('FLOW_MAC_SIGN=1 needs CSC_NAME (the Developer ID certificate name). Add CSC_LINK when the .p12 is not already in the keychain. See docs/release-macos.md.')
}
if (notarize && !sign) fail('FLOW_MAC_NOTARIZE=1 also needs FLOW_MAC_SIGN=1.')
if (notarize && !appleCredentials()) {
  fail('FLOW_MAC_NOTARIZE=1 needs APPLE_KEYCHAIN_PROFILE, or APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, and APPLE_TEAM_ID, or APPLE_API_KEY, APPLE_API_KEY_ID, and APPLE_API_ISSUER.')
}

const env = { ...process.env }
const configArgs = []
if (!sign) {
  env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
  configArgs.push('--config.mac.identity=null', '--config.mac.notarize=false')
} else {
  configArgs.push(`--config.mac.identity=${process.env.CSC_NAME}`)
  configArgs.push(notarize ? '--config.mac.notarize=true' : '--config.mac.notarize=false')
}

console.log(`Karto release verification (${machine})`)
console.log(sign ? `Signing with ${process.env.CSC_NAME || 'CSC_LINK'}.` : 'Unsigned build (identity null).')
if (notarize) console.log('Notarization is enabled.')

// An older build left in release/ would be picked up by the checks below.
rmSync('release', { recursive: true, force: true })
run('npm', ['run', 'build'])
run('npx', ['electron-builder', '--mac', '--arm64', '--publish', 'never', ...configArgs])

const found = walk('release')
const app = found.apps.find((item) => item.includes(`${join('mac-arm64', '')}`)) ?? found.apps[0]
if (!app) fail('no .app under release/.')
const dmg = found.dmgs[0]
const zip = found.zips[0]
if (!dmg) fail('no .dmg under release/.')
if (!zip) fail('no .zip under release/.')
const binary = macBinary(app)
if (!binary) fail(`no executable inside ${app}/Contents/MacOS.`)

console.log(`app=${app}`)
console.log(`dmg=${dmg}`)
console.log(`zip=${zip}`)
console.log(`binary=${binary}`)

// The update feed: the app reads app-update.yml for the address, and latest-mac.yml there names the zip.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const feed = join('release', 'latest-mac.yml')
if (!existsSync(feed) || !readFileSync(feed, 'utf8').startsWith(`version: ${version}\n`)) fail(`release/latest-mac.yml is missing or is not for ${version}.`)
if (!existsSync(join(app, 'Contents', 'Resources', 'app-update.yml'))) fail('the app has no app-update.yml, so it would never find updates.')
if (sign) run('codesign', ['--verify', '--deep', '--strict', app])
if (notarize) {
  run('xcrun', ['stapler', 'validate', app])
  run('spctl', ['--assess', '--type', 'execute', '--verbose', app])
  try {
    notarizeDmg(dmg, feed)
  } catch (error) {
    fail(error.message)
  }
}

// Its own settings folder: the check never reads or moves the settings of a Karto installed on this Mac.
const settings = mkdtempSync(join(tmpdir(), 'karto-release-smoke-'))
const smoke = spawnSync(binary, ['--smoke'], {
  env: { ...env, FLOW_SMOKE: '1', FLOW_SETTINGS_DIR: settings },
  stdio: ['ignore', 'pipe', 'pipe'],
  timeout: 90_000,
})
rmSync(settings, { recursive: true, force: true })
const stdout = smoke.stdout?.toString() ?? ''
const stderr = smoke.stderr?.toString() ?? ''
if (stdout) process.stdout.write(stdout)
if (stderr) process.stderr.write(stderr)
restoreNativeModules()
const line = stdout.split('\n').find((item) => item.startsWith('FLOW_SMOKE '))
if (smoke.status !== 0 || !line) {
  fail(`packaged smoke exited ${smoke.status ?? 'signal'} without a successful FLOW_SMOKE line.`)
}
let report
try {
  report = JSON.parse(line.slice('FLOW_SMOKE '.length))
} catch {
  fail('packaged smoke printed a FLOW_SMOKE line that was not JSON.')
}
if (!report.ok) fail(`packaged smoke reported failures: ${(report.failures ?? []).join('; ')}`)
console.log('ok')

function appleCredentials() {
  const password = process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID
  const api = process.env.APPLE_API_KEY && process.env.APPLE_API_KEY_ID && process.env.APPLE_API_ISSUER
  return Boolean(password || api || process.env.APPLE_KEYCHAIN_PROFILE)
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', env })
  if (result.status !== 0) {
    restoreNativeModules()
    fail(`${command} ${args.join(' ')} exited ${result.status ?? 'signal'}.`)
  }
}

function restoreNativeModules() {
  console.log('Restoring native modules for the system Node ABI.')
  spawnSync('npm', ['rebuild', 'better-sqlite3', '@parcel/watcher'], { stdio: 'inherit', env: process.env })
}

function macBinary(bundle) {
  const mac = join(bundle, 'Contents', 'MacOS')
  if (!existsSync(mac)) return null
  for (const name of ['flow', 'Karto']) {
    const candidate = join(mac, name)
    if (existsSync(candidate)) return candidate
  }
  for (const name of readdirSync(mac)) {
    const candidate = join(mac, name)
    try {
      if ((statSync(candidate).mode & 0o111) !== 0) return candidate
    } catch {
      // skip
    }
  }
  return null
}

function walk(directory) {
  const apps = []
  const dmgs = []
  const zips = []
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current || !existsSync(current)) continue
    for (const name of readdirSync(current)) {
      const absolute = join(current, name)
      let stat
      try {
        stat = statSync(absolute)
      } catch {
        continue
      }
      if (stat.isDirectory()) {
        if (name.endsWith('.app')) apps.push(absolute)
        else stack.push(absolute)
        continue
      }
      if (name.endsWith('.dmg')) dmgs.push(absolute)
      if (name.endsWith('.zip')) zips.push(absolute)
    }
  }
  return { apps, dmgs, zips }
}

function fail(message) {
  console.error(`fail: ${message}`)
  process.exit(1)
}
