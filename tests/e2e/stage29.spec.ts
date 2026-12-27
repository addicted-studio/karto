/**
 * Stage 29: a ChatGPT export as notes. Getting started → Import a ChatGPT export… takes the zip ChatGPT makes,
 * writes one note per chat under ChatGPT/ with the turns in order and code kept, Memory.md from the memories
 * and custom instructions, and a second import adds nothing.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-29')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage29-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  // The export the way ChatGPT makes it: a folder with conversations.json and friends, zipped.
  const exportDir = join(root, 'export')
  mkdirSync(exportDir, { recursive: true })
  writeFileSync(join(exportDir, 'conversations.json'), JSON.stringify([
    {
      title: 'Landing page: copy?', create_time: 1762400000, update_time: 1762450000, current_node: 'c',
      mapping: {
        root: { id: 'root', message: null, parent: null, children: ['a'] },
        a: { id: 'a', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Write a headline for my blog'] } }, parent: 'root', children: ['b'] },
        b: { id: 'b', message: { author: { role: 'assistant' }, content: { content_type: 'text', parts: ['How about: **Less noise, more signal**'] } }, parent: 'a', children: ['c'] },
        c: { id: 'c', message: { author: { role: 'user' }, content: { content_type: 'multimodal_text', parts: [{ asset_pointer: 'file-service://x' }, 'And a shorter one'] } }, parent: 'b', children: [] },
      },
    },
    {
      title: 'Script', create_time: 1762300000,
      mapping: {
        r: { id: 'r', message: null, parent: null, children: ['u'] },
        u: { id: 'u', message: { author: { role: 'user' }, content: { content_type: 'text', parts: ['Give me a script'] } }, parent: 'r', children: ['k'] },
        k: { id: 'k', message: { author: { role: 'assistant' }, content: { content_type: 'code', language: 'python', text: 'print(1)\n' } }, parent: 'u', children: [] },
      },
    },
  ]))
  writeFileSync(join(exportDir, 'memories.json'), JSON.stringify([{ content: 'Lives in Panglao' }, 'Runs a studio']))
  writeFileSync(join(exportDir, 'user.json'), JSON.stringify({ id: 'u', custom_instructions: 'Answer briefly.' }))
  const zip = join(root, 'chatgpt.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', exportDir, zip])
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_ZIP: zip, FLOW_E2E_TOUR: '1' })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('setup').waitFor({ timeout: 20_000 })
    await page.getByTestId('tour-skip').click()

    if (!(await page.getByTestId('setup-chatgpt').count())) await page.getByTestId('setup-open-notes').click()
    await page.getByTestId('setup-chatgpt').click()
    await page.getByTestId('setup-note').waitFor({ timeout: 20_000 })
    const noteText = await page.getByTestId('setup-note').innerText()
    if (!noteText.includes('3 notes')) throw new Error(`Unexpected import note: ${noteText}`)
    const landing = join(vault, 'ChatGPT', 'Landing page copy.md')
    if (!existsSync(landing)) throw new Error(`The chat note did not land: ${readdirSync(join(vault, 'ChatGPT')).join(', ')}`)
    const text = readFileSync(landing, 'utf8')
    if (!text.includes('# Landing page: copy?') || !text.includes('**Я:**\n\nWrite a headline') || !text.includes('**ChatGPT:**\n\nHow about') || !text.includes('And a shorter one') || text.includes('asset_pointer')) throw new Error(`The chat note is off:\n${text}`)
    const script = readFileSync(join(vault, 'ChatGPT', 'Script.md'), 'utf8')
    if (!script.includes('```python\nprint(1)\n```')) throw new Error(`The code block was lost:\n${script}`)
    const memory = readFileSync(join(vault, 'ChatGPT', 'Memory.md'), 'utf8')
    if (!memory.includes('- Lives in Panglao') || !memory.includes('- Runs a studio') || !memory.includes('Answer briefly.')) throw new Error(`Memory.md is off:\n${memory}`)
    await capture(app, page, 'chatgpt-1600x900.png')

    // Again: nothing is overwritten, nothing is doubled.
    if (!(await page.getByTestId('setup-chatgpt').count())) await page.getByTestId('setup-open-notes').click()
    await page.getByTestId('setup-chatgpt').click()
    await page.getByTestId('setup-note').filter({ hasText: 'already there' }).waitFor({ timeout: 20_000 })
    if (readdirSync(join(vault, 'ChatGPT')).length !== 3) throw new Error('The second import added files.')
    if (readFileSync(landing, 'utf8') !== text) throw new Error('The second import rewrote a note.')

    // The note opens and reads as a chat.
    await page.locator('[data-entry="ChatGPT"]').click()
    await page.locator('[data-entry="Landing page copy.md"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-entry="Landing page copy.md"]').click()
    await page.locator('[data-testid="note"]', { hasText: 'Less noise, more signal' }).waitFor({ timeout: 10_000 })
    // The rules between turns draw as lines, not as dashes.
    await page.locator('.cm-content .cm-line.cm-rule').first().waitFor({ timeout: 10_000 })
    await capture(app, page, 'chat-note-1600x900.png')
    console.log('stage 29 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function launch(env: Record<string, string>): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  Object.assign(processEnv, env)
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, name: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    win.setContentSize(1600, 900)
  })
  await page.waitForTimeout(150)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  writeFileSync(join(screenshotDir, name), Buffer.from(png, 'base64'))
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
