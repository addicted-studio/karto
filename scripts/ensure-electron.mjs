import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)

let packageJson
try {
  packageJson = require.resolve('electron/package.json')
} catch {
  console.error('The electron package is not installed.')
  process.exit(1)
}

const root = dirname(packageJson)
const pathFile = join(root, 'path.txt')
const installScript = join(root, 'install.js')

function binaryPath() {
  if (!existsSync(pathFile)) return null
  const relative = readFileSync(pathFile, 'utf8').trim()
  if (!relative) return null
  return join(root, 'dist', relative)
}

const current = binaryPath()
if (current && existsSync(current)) process.exit(0)

if (!existsSync(installScript)) {
  console.error('electron/install.js is missing, so the Electron binary cannot be downloaded.')
  process.exit(1)
}

console.log('Electron binary is missing. Running node node_modules/electron/install.js')
const result = spawnSync(process.execPath, [installScript], { stdio: 'inherit' })
if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1)

const installed = binaryPath()
if (!installed || !existsSync(installed)) {
  console.error('electron/install.js finished, but the Electron binary is still missing.')
  process.exit(1)
}
