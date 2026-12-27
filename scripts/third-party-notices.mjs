/**
 * Writes THIRD-PARTY-NOTICES.md: the license texts of everything the packaged app carries.
 * Run after `npm ci`: node scripts/third-party-notices.mjs
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Built into the window by Vite, so listed under devDependencies
const BUNDLED = ['@fontsource-variable/golos-text', '@fontsource-variable/piazzolla', 'katex', 'mermaid', 'pdfjs-dist']
// License files that lie beside parts of a package
const PARTS = { 'pdfjs-dist': ['cmaps', 'standard_fonts', 'wasm', 'iccs'] }

const root = JSON.parse(readFileSync('package.json', 'utf8'))
const queue = [...Object.keys(root.dependencies), ...BUNDLED].map((name) => [name, '.'])
const seen = new Map()

function locate(name, from) {
  for (let at = from; ; at = at.slice(0, Math.max(at.lastIndexOf('/node_modules/'), 0)) || '.') {
    const path = join(at, 'node_modules', name)
    if (existsSync(join(path, 'package.json'))) return path
    if (at === '.') return null
  }
}

while (queue.length) {
  const [name, from] = queue.shift()
  const path = locate(name, from)
  if (!path || seen.has(path)) continue
  const info = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  const texts = []
  for (const part of ['', ...(PARTS[name] ?? [])]) {
    if (!existsSync(join(path, part))) continue
    for (const file of readdirSync(join(path, part)).sort()) {
      if (/^(licen[cs]e|copying|notice)/i.test(file) && !/\.(js|ts|json)$/.test(file)) {
        texts.push([join(part, file), readFileSync(join(path, part, file), 'utf8').trim()])
      }
    }
  }
  seen.set(path, { name, version: info.version, license: info.license ?? 'see text', texts })
  for (const dep of Object.keys({ ...info.dependencies, ...info.optionalDependencies })) queue.push([dep, path])
}

const all = [...seen.values()].sort((a, b) => (a.name + a.version < b.name + b.version ? -1 : 1))
const groups = new Map()
for (const item of all) for (const [file, text] of item.texts) {
  const users = groups.get(text) ?? []
  users.push(`${item.name} ${item.version}${/^licen[cs]e(\.\w+)?$/i.test(file) ? '' : ` (${file})`}`)
  groups.set(text, users)
}
const fence = '`````'
writeFileSync('THIRD-PARTY-NOTICES.md', [
  '# Third-party notices', '',
  'Karto includes these components, each under its own license. Made by `scripts/third-party-notices.mjs`.', '',
  '| Component | Version | License |', '| --- | --- | --- |',
  ...all.map((item) => `| ${item.name} | ${item.version} | ${typeof item.license === 'string' ? item.license : JSON.stringify(item.license)} |`), '',
  ...[...groups].flatMap(([text, users]) => [`## ${users.join(', ')}`, '', fence, text, fence, '']),
].join('\n'))
console.log(`${all.length} components, no license file: ${all.filter((item) => !item.texts.length).map((item) => item.name).join(', ') || 'none'}`)
