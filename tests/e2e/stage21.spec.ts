/**
 * Stage 21: tables grow in place. Enter in a table adds a row under the cursor's row, Tab in the last cell adds
 * a row, and the strip under the table adds a row or a column; every edit lands as Markdown in the file.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-21')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage21-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  const notePath = join(vault, 'Plan.md')
  writeFileSync(notePath, '# Plan\n\n| Name | State |\n| --- | --- |\n| Daisy | live |\n| Karto | soon |\n\nAfter the table.\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Plan.md"]').waitFor()
    await page.locator('[data-entry="Plan.md"]').click()
    await page.getByTestId('note-text').waitFor()
    const rows = page.locator('.cm-content .cm-line.cm-table-row')
    await rows.first().waitFor()
    if ((await rows.count()) !== 3) throw new Error(`Expected 3 rows, saw ${await rows.count()}.`)
    await page.getByTestId('table-tools').waitFor()

    // Enter in the Daisy row: a new row under it, the cursor in its first cell, typing fills that cell.
    await page.locator('.cm-content .note-cell', { hasText: 'Daisy' }).first().click()
    await page.keyboard.press('Enter')
    await page.keyboard.type('Gear')
    await saved(page)
    let text = readFileSync(notePath, 'utf8')
    if (!text.includes('| Daisy | live |\n| Gear  |   |') && !text.includes('| Daisy | live |\n|Gear   |   |') && !/\| Daisy \| live \|\n\|\s*Gear\s*\|\s*\|/.test(text)) throw new Error(`Enter did not add a row under Daisy:\n${text}`)
    if (text.includes('| Daisy |\n')) throw new Error(`Enter broke the Daisy row:\n${text}`)
    if ((await rows.count()) !== 4) throw new Error(`Expected 4 rows after Enter, saw ${await rows.count()}.`)

    // + Column: every row gets a cell, the delimiter too, and the cursor is in the new header cell.
    await page.getByTestId('table-add-column').click()
    await page.keyboard.type('Owner')
    await saved(page)
    text = readFileSync(notePath, 'utf8')
    if (!/\| Name \| State \|\s*Owner\s*\|/.test(text)) throw new Error(`The header did not get the Owner cell:\n${text}`)
    if (!text.includes('| --- | --- | --- |')) throw new Error(`The delimiter did not grow:\n${text}`)
    if (!/\| Karto \| soon \|\s*\|/.test(text)) throw new Error(`The Karto row did not grow:\n${text}`)
    await capture(app, page, 'table-grown-1600x900.png')

    // + Row: a row at the end; Tab from the last cell adds one more.
    await page.getByTestId('table-add-row').click()
    await page.keyboard.type('Veyr')
    await saved(page)
    text = readFileSync(notePath, 'utf8')
    if (!/\| Karto \| soon \|\s*\|\n\|\s*Veyr\s*\|\s*\|\s*\|\n\nAfter the table\./.test(text)) throw new Error(`+ Row did not add a row at the end:\n${text}`)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Reach')
    await saved(page)
    text = readFileSync(notePath, 'utf8')
    if (!/Veyr[^\n]*\n\|\s*Reach\s*\|/.test(text)) throw new Error(`Tab from the last cell did not add a row:\n${text}`)
    if ((await rows.count()) !== 6) throw new Error(`Expected 6 rows at the end, saw ${await rows.count()}.`)
    if ((await page.locator('.cm-content').innerText()).includes('| Name')) throw new Error('Pipes showed up.')
    console.log('stage 21 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function saved(page: Page): Promise<void> {
  await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
  await page.waitForTimeout(700)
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
