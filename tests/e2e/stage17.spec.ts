/**
 * Stage 17: Obsidian Bases. A `.base` file opens as a screen with its views: a table sorted as the view
 * asks, a cards view grouped by a property, a filtered view; a row opens the note.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-17')

const BASE = `filters:
  and:
    - type == "project"
    - file.folder == "business/projects"
properties:
  file.name:
    displayName: Project
  status:
    displayName: Status
views:
  - type: table
    name: All projects
    order:
      - file.name
      - status
      - platform
    sort:
      - property: updated
        direction: DESC
  - type: cards
    name: Board by status
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - platform
  - type: table
    name: macOS only
    filters:
      and:
        - tags.contains("macos") OR platform.contains("macOS")
    order:
      - file.name
`

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage17-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'business', 'projects'), { recursive: true })
  writeFileSync(join(vault, 'business', 'projects', 'INDEX.base'), BASE)
  writeFileSync(join(vault, 'business', 'projects', 'daisy.md'), '---\ntype: project\nstatus: live\nplatform: macOS\nupdated: 2026-10-28\ntags: [daisy, macos]\n---\n# Daisy\n')
  writeFileSync(join(vault, 'business', 'projects', 'gear.md'), '---\ntype: project\nstatus: paused\nplatform: ios\nupdated: 2026-09-01\n---\n# Gear\n')
  writeFileSync(join(vault, 'business', 'projects', 'lumen.md'), '---\ntype: project\nstatus: live\nplatform: ios\nupdated: 2026-10-30\n---\n# Lumen\n')
  writeFileSync(join(vault, 'business', 'projects', 'notes.md'), '---\ntype: note\n---\n# Not a project\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="business"]').click()
    await page.locator('[data-entry="projects"]').click()
    await page.locator('[data-entry="INDEX.base"]').click()
    const base = page.getByTestId('base')
    await base.getByTestId('base-table').waitFor({ timeout: 20_000 })

    // The first view: three projects, newest first, with the display names as headers; the note is left out.
    const headers = await base.locator('thead th').allInnerTexts()
    if (headers[0] !== 'Project' || headers[1] !== 'Status') throw new Error(`Headers are not the display names: ${headers.join(' | ')}`)
    let rows = await base.getByTestId('base-row').allInnerTexts()
    if (rows.length !== 3) throw new Error(`Expected 3 rows, saw ${rows.length}: ${rows.join(' | ')}`)
    if (!rows[0]?.startsWith('lumen') || !rows[1]?.startsWith('daisy') || !rows[2]?.startsWith('gear')) throw new Error(`Rows are not newest first: ${rows.join(' | ')}`)
    await capture(app, page, 'table-1600x900.png')

    // The cards view groups by status.
    await base.getByTestId('base-view').filter({ hasText: 'Board by status' }).click()
    await base.getByTestId('base-group').first().waitFor()
    const groups = await base.getByTestId('base-group').allInnerTexts()
    if (groups.length !== 2 || !groups[0]?.startsWith('live') || !groups[1]?.startsWith('paused')) throw new Error(`Groups are wrong: ${groups.join(' || ')}`)
    await capture(app, page, 'cards-1600x900.png')

    // The filtered view keeps only the macOS project; its row opens the note.
    await base.getByTestId('base-view').filter({ hasText: 'macOS only' }).click()
    await base.getByTestId('base-table').waitFor()
    rows = await base.getByTestId('base-row').allInnerTexts()
    if (rows.length !== 1 || !rows[0]?.startsWith('daisy')) throw new Error(`The filtered view is wrong: ${rows.join(' | ')}`)
    // The name opens the note; the other cells edit in place since Stage 28.
    await base.getByTestId('base-row').first().getByTestId('base-open').click()
    await waitForTitle(page, 'daisy')
    console.log('stage 17 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function waitForTitle(page: Page, title: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if ((await page.getByTestId('note-title').inputValue().catch(() => '')) === title) return
    await page.waitForTimeout(250)
  }
  throw new Error(`The note “${title}” did not open.`)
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
