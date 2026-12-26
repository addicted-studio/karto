/**
 * Stage 33: pockets beside the chat. Files added through the picker and from the sidebar show as icons;
 * a selected tile and ⌘C put the file itself on the clipboard; double-click opens a note in Karto; ⌫ takes
 * a file out; a second pocket is made and removed; everything lands in .karto/pocket.json.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-33')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage33-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const outside = join(root, 'outside')
  mkdirSync(join(vault, 'agents'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  writeFileSync(join(vault, 'agents', 'brief.md'), '# Brief for agents\n\nRead this first.\n')
  writeFileSync(join(outside, 'deck.pdf'), '%PDF-1.4\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_POCKET: `${join(outside, 'deck.pdf')}\n${join(vault, 'agents', 'brief.md')}` })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.getByTestId('pocket').waitFor({ timeout: 15_000 })

    // Add files: an outside PDF by its absolute path and a note of the folder by its relative one, as icons.
    await page.getByTestId('pocket-add').click()
    await page.locator('[data-testid="pocket-item"][data-name="deck.pdf"]').waitFor({ timeout: 15_000 })
    await page.locator('[data-testid="pocket-item"][data-name="brief.md"]').waitFor({ timeout: 15_000 })
    const saved = JSON.parse(readFileSync(join(vault, '.karto', 'pocket.json'), 'utf8')) as { pockets: Array<{ name: string; items: Array<{ path: string }> }> }
    const paths = saved.pockets[0]!.items.map((item) => item.path)
    if (!paths.includes('agents/brief.md') || !paths.includes(join(outside, 'deck.pdf'))) throw new Error(`pocket.json paths: ${paths.join(', ')}`)
    const icons = await page.locator('[data-testid="pocket-item"] .pocket-icon img').count()
    if (icons !== 2) throw new Error(`Tiles with a system icon: ${icons}`)
    await capture(app, page, 'pocket-1600x900.png')

    // Click a tile, ⌘C: the file is on the clipboard as a file, the way Finder puts it.
    await page.locator('[data-testid="pocket-item"][data-name="deck.pdf"]').click()
    await page.keyboard.press('Meta+c')
    await page.getByTestId('pocket-flash').filter({ hasText: 'Copied' }).waitFor({ timeout: 10_000 })
    const onClipboard = execFileSync('osascript', ['-e', 'POSIX path of (the clipboard as «class furl»)'], { encoding: 'utf8' }).trim()
    if (!onClipboard.endsWith('/outside/deck.pdf')) throw new Error(`The clipboard holds: ${onClipboard}`)

    // Double-click a note: it opens in Karto.
    await page.locator('[data-testid="pocket-item"][data-name="brief.md"]').dblclick()
    await page.locator('[data-testid="note"]', { hasText: 'Read this first.' }).waitFor({ timeout: 10_000 })

    // A second pocket, then back; ⌫ takes a file out; the second pocket is removed.
    await page.getByTestId('pocket-new').click()
    await page.getByTestId('pocket-name').fill('For agents')
    await page.keyboard.press('Enter')
    await page.locator('[data-testid="pocket-tab"][aria-selected="true"]', { hasText: 'For agents' }).waitFor({ timeout: 10_000 })
    if ((await page.getByTestId('pocket-item').count()) !== 0) throw new Error('The new pocket is not empty.')
    await page.locator('[data-testid="pocket-tab"]', { hasText: 'Pocket' }).first().click()
    await page.locator('[data-testid="pocket-item"][data-name="deck.pdf"]').click()
    await page.keyboard.press('Backspace')
    await page.locator('[data-testid="pocket-item"][data-name="deck.pdf"]').waitFor({ state: 'detached', timeout: 10_000 })
    await page.locator('[data-testid="pocket-tab"]', { hasText: 'For agents' }).click({ button: 'right' })
    await page.getByTestId('pocket-delete').click()
    await page.locator('[data-testid="pocket-tab"]', { hasText: 'For agents' }).waitFor({ state: 'detached', timeout: 10_000 })
    const after = JSON.parse(readFileSync(join(vault, '.karto', 'pocket.json'), 'utf8')) as { pockets: Array<{ name: string; items: Array<{ path: string }> }> }
    if (after.pockets.length !== 1 || after.pockets[0]!.items.map((item) => item.path).join() !== 'agents/brief.md') throw new Error(`pocket.json after: ${JSON.stringify(after)}`)
    console.log('stage 33 e2e ok')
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
