/**
 * Stage 12: priorities P0–P3 with the old names still read, the Important mark with its filter, and the side
 * panel: a card opens the task beside the board, cards switch it, Expand makes it the page, Escape closes it.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-12')

function task(id: string, title: string, priority: string, important: boolean | null): string {
  return [
    '---', 'flow:', '  schema: 1', '  kind: task', `  id: "${id}"`, `  title: "${title}"`, '  area: work', '  project_id: null',
    '  status: backlog', '  assignee_id: null', `  priority: ${priority}`, ...(important === null ? [] : [`  important: ${important}`]),
    '  due_date: null', '  inbox: false', '  created_at: "2026-11-01T00:00:00Z"', '  updated_at: "2026-11-01T00:00:00Z"', '  completed_at: null', '---',
    `Body of ${title}.`, '',
  ].join('\n')
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage12-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Tasks'), { recursive: true })
  writeFileSync(join(vault, 'Tasks', 'alpha.md'), task('t-alpha', 'Alpha', 'p0', true))
  writeFileSync(join(vault, 'Tasks', 'beta.md'), task('t-beta', 'Beta', 'high', null))
  writeFileSync(join(vault, 'Tasks', 'gamma.md'), task('t-gamma', 'Gamma', 'p3', false))
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('nav-all-tasks').waitFor()
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').first().waitFor()

    // Chips: P0 and a star on Alpha, the old "high" reads as P1.
    const alpha = page.locator('[data-task-id="t-alpha"]')
    if (!(await alpha.innerText()).includes('P0')) throw new Error('Alpha does not show P0.')
    if ((await alpha.getAttribute('data-important')) !== 'true' || (await alpha.getByTestId('card-important').innerText()).trim() !== '⚡') throw new Error('Alpha does not wear the ⚡ badge.')
    if (!(await page.locator('[data-task-id="t-beta"]').innerText()).includes('P1')) throw new Error('The old "high" did not read as P1.')

    // The side panel opens from a card, the board stays, the card is highlighted.
    await alpha.click()
    const peek = page.getByTestId('task-peek')
    await peek.waitFor()
    if ((await peek.getByTestId('task-title').inputValue()) !== 'Alpha') throw new Error('The panel did not show Alpha.')
    await page.getByTestId('task-card').first().waitFor()
    if ((await alpha.getAttribute('data-active')) !== 'true') throw new Error('The open card is not highlighted.')
    await capture(app, page, 'peek-1600x900.png')

    // Another card switches the panel without leaving the board.
    await page.locator('[data-task-id="t-gamma"]').click()
    await waitForPeekTitle(page, 'Gamma')
    if ((await alpha.getAttribute('data-active')) === 'true') throw new Error('Alpha stayed highlighted.')

    // Mark Gamma important from the panel and raise it to P1; the file follows.
    await peek.getByTestId('task-important').click()
    await peek.getByTestId('task-priority').click()
    const current = page
    await current.getByRole('menuitemradio', { name: /P1/ }).click().catch(async () => {
      await current.locator('[role="menuitem"], [role="menuitemradio"], .menu-item', { hasText: 'P1' }).first().click()
    })
    let gamma = ''
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await page.waitForTimeout(250)
      gamma = readFileSync(join(vault, 'Tasks', 'gamma.md'), 'utf8')
      if (gamma.includes('important: true') && gamma.includes('priority: p1')) break
    }
    if (!gamma.includes('important: true') || !gamma.includes('priority: p1')) throw new Error(`The panel edits did not reach the file: ${gamma}`)

    // Expand: the task becomes the page, the panel closes.
    await peek.getByTestId('peek-expand').click()
    await page.getByTestId('task-peek').waitFor({ state: 'hidden' })
    await page.locator('main [data-testid="task-detail"][data-mode="page"]').waitFor()
    if ((await page.locator('main').getByTestId('task-title').inputValue()) !== 'Gamma') throw new Error('Expand did not open Gamma as the page.')
    await capture(app, page, 'expanded-1600x900.png')
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    await page.getByTestId('task-card').first().waitFor()

    // Escape closes the panel.
    await page.locator('[data-task-id="t-beta"]').click()
    await page.getByTestId('task-peek').waitFor()
    await page.keyboard.press('Escape')
    await page.getByTestId('task-peek').waitFor({ state: 'hidden' })

    // The Important filter leaves only the marked tasks.
    await openFilters(page)
    await page.getByTestId('filter-important').click()
    await page.getByRole('menuitemradio', { name: 'Only important' }).click()
    for (let attempt = 0; attempt < 40 && (await page.getByTestId('task-card').count()) !== 2; attempt += 1) await page.waitForTimeout(250)
    if ((await page.getByTestId('task-card').count()) !== 2) throw new Error('The Important filter did not leave two cards.')
    const titles = await page.getByTestId('task-card').allInnerTexts()
    if (titles.some((text) => text.includes('Beta'))) throw new Error('The Important filter kept Beta.')
    await capture(app, page, 'important-1600x900.png')
    console.log('stage 12 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function waitForPeekTitle(page: Page, title: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if ((await page.getByTestId('task-peek').getByTestId('task-title').inputValue().catch(() => '')) === title) return
    await page.waitForTimeout(250)
  }
  throw new Error(`The panel did not switch to “${title}”.`)
}

async function openFilters(page: Page): Promise<void> {
  if (await page.getByTestId('filters-popover').count()) return
  await page.getByTestId('filters-button').click()
  await page.getByTestId('filters-popover').waitFor()
}

async function launch(env: { FLOW_SETTINGS_DIR: string; FLOW_E2E_PICK: string }): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_SETTINGS_DIR = env.FLOW_SETTINGS_DIR
  processEnv.FLOW_E2E_PICK = env.FLOW_E2E_PICK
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
