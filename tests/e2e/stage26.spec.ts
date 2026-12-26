/**
 * Stage 26: canvases where the work is. `![[Map.canvas]]` in a note shows the canvas in the note and a click
 * opens it; a project has a Map: `Projects/<name>/Map.canvas`, made once with the project's name on a card.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-26')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage26-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'boards'), { recursive: true })
  writeFileSync(join(vault, 'boards', 'Map.canvas'), JSON.stringify({
    nodes: [
      { id: 'aaaaaaaaaaaaaaaa', type: 'text', x: 0, y: 0, width: 220, height: 60, text: '**Goal**' },
      { id: 'bbbbbbbbbbbbbbbb', type: 'text', x: 320, y: 0, width: 220, height: 60, text: 'First step', color: '4' },
    ],
    edges: [{ id: 'cccccccccccccccc', fromNode: 'aaaaaaaaaaaaaaaa', toNode: 'bbbbbbbbbbbbbbbb', label: 'then' }],
  }, null, '\t'))
  writeFileSync(join(vault, 'Plan.md'), '# Plan\n\nThe map of it:\n\n![[Map.canvas]]\n\nAnd a missing one:\n\n![[Nowhere.canvas]]\n\nAfter.\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Plan.md"]').waitFor({ timeout: 20_000 })
    await page.locator('[data-entry="Plan.md"]').click()
    await page.getByTestId('note-text').waitFor()

    // The canvas is drawn in the note, found by its name in another folder; the missing one says so.
    const preview = page.getByTestId('canvas-preview')
    await preview.waitFor({ timeout: 10_000 })
    await page.waitForFunction(`document.querySelector('[data-testid="canvas-preview"]')?.getAttribute('data-nodes') === '2'`, undefined, { timeout: 10_000 })
    if ((await preview.getAttribute('data-path')) !== 'boards/Map.canvas') throw new Error(`The embed resolved to ${await preview.getAttribute('data-path')}`)
    if (!(await preview.innerText()).includes('Goal') || (await preview.innerText()).includes('**')) throw new Error('The embedded cards are not rendered.')
    await page.locator('.note-canvas-embed', { hasText: 'No canvas named' }).waitFor({ timeout: 10_000 })
    if ((await page.locator('.cm-content').innerText()).includes('![[')) throw new Error('The embed source is shown.')
    await capture(app, page, 'embed-1600x900.png')

    // A click on it opens the canvas itself.
    await preview.click()
    await page.getByTestId('canvas-stage').waitFor({ timeout: 10_000 })
    await count(page, 2, 1)

    // A project's Map: made once beside its journal, with the project's name on the first card.
    await page.getByTestId('new-project').click()
    await page.getByTestId('new-project-dialog').waitFor()
    await page.getByTestId('project-name').fill('Launch')
    await page.getByTestId('create-project-submit').click()
    await page.getByTestId('project-title').waitFor()
    await page.getByTestId('project-map').click()
    await page.getByTestId('canvas-stage').waitFor({ timeout: 10_000 })
    await count(page, 1, 0)
    const mapPath = join(vault, 'Projects', 'Launch', 'Map.canvas')
    if (!existsSync(mapPath) || !readFileSync(mapPath, 'utf8').includes('# Launch')) throw new Error('The project map was not made with the project name.')
    // Grow it, leave, come back through the button: the same file, with what was added.
    await page.locator('[data-testid="canvas-node"]').first().click()
    await page.keyboard.press('Tab')
    await page.keyboard.type('Scope')
    await page.keyboard.press('Escape')
    await count(page, 2, 1)
    await saved(page)
    await capture(app, page, 'project-map-1600x900.png')
    await page.getByTestId('nav-project').click()
    await page.getByTestId('project-title').waitFor()
    await page.getByTestId('project-map').click()
    await page.getByTestId('canvas-stage').waitFor({ timeout: 10_000 })
    await count(page, 2, 1)
    if (!readFileSync(mapPath, 'utf8').includes('Scope')) throw new Error('The project map lost what was added.')
    console.log('stage 26 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function count(page: Page, nodes: number, edges: number): Promise<void> {
  await page.waitForFunction(`(() => { const s = document.querySelector('[data-testid="canvas-stage"]'); return s && s.getAttribute('data-nodes') === '${nodes}' && s.getAttribute('data-edges') === '${edges}' })()`, undefined, { timeout: 10_000 })
}

async function saved(page: Page): Promise<void> {
  // The save waits for a quiet half second after the last change, so give it time to start before looking.
  await page.waitForTimeout(800)
  await page.getByTestId('canvas-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(200)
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
