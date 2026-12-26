import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const binary = findBinary('release')
if (!binary) {
  console.error('No packaged Karto binary under release/. Run npm run package:linux first.')
  process.exit(1)
}

console.log(`Running ${binary} --smoke`)
const child = spawn(binary, ['--no-sandbox', '--disable-gpu', '--smoke'], {
  env: { ...process.env, FLOW_SMOKE: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})

let stdout = ''
let stderr = ''
let finished = false
child.stdout.on('data', (chunk) => {
  stdout += chunk.toString()
  process.stdout.write(chunk)
})
child.stderr.on('data', (chunk) => {
  stderr += chunk.toString()
  process.stderr.write(chunk)
})

const timer = setTimeout(() => {
  child.kill('SIGKILL')
  finish(1, 'Packaged smoke timed out after 90s.')
}, 90_000)

child.on('exit', (code) => {
  const line = stdout.split('\n').find((item) => item.startsWith('FLOW_SMOKE '))
  if (!line) {
    finish(code || 1, 'Packaged app did not print a FLOW_SMOKE result.')
    return
  }
  const report = JSON.parse(line.slice('FLOW_SMOKE '.length))
  console.log(`Smoke ok=${report.ok} exit=${code}`)
  finish(report.ok ? 0 : 1)
})

function finish(code, message) {
  if (finished) return
  finished = true
  clearTimeout(timer)
  if (message) console.error(message)
  if (stderr.trim() && code !== 0) console.error(stderr.slice(-2000))
  console.log('Restoring native modules for the system Node ABI.')
  spawnSync('npm', ['rebuild', 'better-sqlite3', '@parcel/watcher'], { stdio: 'inherit' })
  process.exit(code)
}

function findBinary(directory) {
  if (!existsSync(directory)) return null
  const preferred = new Set(['flow', 'Karto'])
  const stack = [directory]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const name of readdirSync(current)) {
      const absolute = join(current, name)
      const stat = statSync(absolute)
      if (stat.isDirectory()) {
        if (name.toLowerCase().endsWith('.app')) {
          for (const candidate of preferred) {
            const mac = join(absolute, 'Contents', 'MacOS', candidate)
            if (existsSync(mac)) return mac
          }
        }
        stack.push(absolute)
        continue
      }
      if (preferred.has(name) && (stat.mode & 0o111) !== 0) return absolute
    }
  }
  return null
}
