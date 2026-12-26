/**
 * Stage 22: the notes graph. Graph in the sidebar shows every note and the links between them; a click on a
 * node opens the note; Show in graph on a note gives the local graph; the filter narrows it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-22')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage22-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'projects'), { recursive: true })
  writeFileSync(join(vault, 'MOC.md'), '# MOC\n\n[[Daisy]] and [[projects/Gear]] and [[Nowhere]].\n')
  writeFileSync(join(vault, 'projects', 'Daisy.md'), '# Daisy\n\nSee [[Gear]].\n')
  writeFileSync(join(vault, 'projects', 'Gear.md'), '# Gear\n')
  writeFileSync(join(vault, 'Pool.md'), '# Pool\n\nNo links.\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(1500)

    // The whole graph: four notes, three links, one dangling.
    await page.getByTestId('nav-graph').click()
    const canvas = page.getByTestId('graph-canvas')
    await canvas.waitFor()
    await page.waitForFunction("document.querySelector('[data-testid=\"graph-canvas\"]')?.getAttribute('data-nodes') === '4'", undefined, { timeout: 15_000 })
    if ((await canvas.getAttribute('data-edges')) !== '3') throw new Error(`Expected 3 edges, saw ${await canvas.getAttribute('data-edges')}.`)
    const subtitle = await page.locator('[data-testid="graph"] .subtitle').innerText()
    if (!subtitle.includes('4 notes, 3 links') || !subtitle.includes('1 link points at no note')) throw new Error(`Unexpected subtitle: ${subtitle}`)
    await page.waitForTimeout(2500)
    await capture(app, page, 'graph-1600x900.png')

    // The filter narrows it to the match and its neighbours.
    await page.getByTestId('graph-filter').fill('Gear')
    await page.waitForFunction("document.querySelector('[data-testid=\"graph-canvas\"]')?.getAttribute('data-nodes') === '3'", undefined, { timeout: 5_000 })
    await page.getByTestId('graph-filter').fill('')

    // A click on a node opens its note: find Gear's body through the canvas's hover attribute by scanning.
    const box = await canvas.boundingBox()
    if (!box) throw new Error('No canvas box.')
    let clicked = false
    outer: for (let y = 40; y < box.height - 40; y += 12) {
      for (let x = 40; x < box.width - 40; x += 12) {
        await page.mouse.move(box.x + x, box.y + y)
        const hover = await canvas.getAttribute('data-hover')
        if (hover === 'projects/Gear.md') {
          await page.mouse.down()
          await page.mouse.up()
          clicked = true
          break outer
        }
      }
    }
    if (!clicked) throw new Error('Gear was never under the pointer.')
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    // The note screen shows "Loading note…" for a moment; wait for the note itself.
    await page.locator('[data-testid="note"]', { hasText: 'Gear' }).waitFor({ timeout: 10_000 }).catch(() => {
      throw new Error('The click did not open Gear.')
    })

    // Show in graph on the note: the local graph around Gear, depth 1 has 3 notes, depth 2 still 3 (Pool is apart).
    await page.getByTestId('note-more').click()
    await page.getByTestId('note-graph').click()
    await page.waitForFunction("document.querySelector('[data-testid=\"graph-canvas\"]')?.getAttribute('data-nodes') === '3'", undefined, { timeout: 10_000 })
    const title = await page.locator('[data-testid="graph"] h1').innerText()
    if (!title.includes('Gear')) throw new Error(`Local graph title: ${title}`)
    await page.getByTestId('graph-depth-2').click()
    await page.waitForTimeout(300)
    if ((await canvas.getAttribute('data-nodes')) !== '3') throw new Error('Depth 2 changed the local graph wrongly.')
    await capture(app, page, 'local-graph-1600x900.png')
    await page.getByTestId('graph-whole').click()
    await page.waitForFunction("document.querySelector('[data-testid=\"graph-canvas\"]')?.getAttribute('data-nodes') === '4'", undefined, { timeout: 5_000 })
    console.log('stage 22 e2e ok')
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
