/**
 * Stage 28: clients without cards. New note → client makes Clients/<name>.md from Karto's template and
 * Clients/Clients.base beside it; the base's table edits a cell in place (a choice, a date, text) and the
 * note's frontmatter follows; the name opens the note.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-28')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage28-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Clients'), { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  writeFileSync(join(vault, 'Clients', 'Acme.md'), '---\ntype: client\nstatus: active\nchannel: telegram\nlast_contact: 2026-10-20\nnext_step: Send the offer\nvalue: 1200\n---\n\n# Acme\n')
  writeFileSync(join(vault, 'Clients', 'Globex.md'), '---\ntype: client\nstatus: lead\nchannel: instagram\nlast_contact: 2026-11-01\nnext_step: ""\nvalue: ""\n---\n\n# Globex\n')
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

    // A new client from + : the folder is Clients, the note comes from Karto's template, the base appears.
    await page.getByTestId('new-note').click()
    await page.getByTestId('template-client').click()
    if ((await page.getByTestId('new-note-folder').inputValue()) !== 'Clients') throw new Error('The client tile did not set the folder.')
    await page.getByTestId('new-note-name').fill('Initech')
    await page.getByTestId('new-note-submit').click()
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    const initech = readFileSync(join(vault, 'Clients', 'Initech.md'), 'utf8')
    if (!initech.includes('type: client') || !initech.includes('status: lead') || !initech.includes('# Initech') || initech.includes('YYYY-MM-DD')) throw new Error(`The client note is off:\n${initech}`)
    if (!existsSync(join(vault, 'Clients', 'Clients.base'))) throw new Error('Clients.base was not made.')

    // The base: three clients in the table, Acme first by last contact DESC… no: Globex (11-01) then Acme (10-20), Initech today first.
    await page.locator('[data-entry="Clients"]').click()
    await page.locator('[data-entry="Clients.base"]').waitFor({ timeout: 10_000 })
    await page.locator('[data-entry="Clients.base"]').click()
    await page.getByTestId('base-table').waitFor({ timeout: 20_000 })
    await page.waitForFunction(`document.querySelectorAll('[data-testid="base-row"]').length === 3`, undefined, { timeout: 20_000 })
    const names = await page.locator('[data-testid="base-open"]').allInnerTexts()
    if (names[0] !== 'Initech' || names[1] !== 'Globex' || names[2] !== 'Acme') throw new Error(`Rows by last contact: ${names.join(', ')}`)
    await capture(app, page, 'clients-1600x900.png')

    // A choice cell: status of Globex from lead to active through the list of values the column has.
    const globex = page.locator('[data-testid="base-row"][data-path="Clients/Globex.md"]')
    await globex.locator('[data-testid="base-cell"][data-column="status"]').click()
    const select = page.getByTestId('base-cell-select')
    await select.waitFor()
    await select.selectOption('active')
    await page.waitForFunction(`document.querySelector('[data-testid="base-row"][data-path="Clients/Globex.md"] [data-testid="base-cell"][data-column="status"]')?.textContent === 'active'`, undefined, { timeout: 10_000 })
    const globexText = readFileSync(join(vault, 'Clients', 'Globex.md'), 'utf8')
    if (!globexText.includes('status: active') || !globexText.includes('channel: instagram') || !globexText.includes('# Globex')) throw new Error(`Globex after the cell edit:\n${globexText}`)

    // A text cell: next step typed and entered.
    await globex.locator('[data-testid="base-cell"][data-column="next_step"]').click()
    const input = page.getByTestId('base-cell-input')
    await input.waitFor()
    await input.fill('Call on Monday')
    await page.keyboard.press('Enter')
    await page.waitForFunction(`document.querySelector('[data-testid="base-row"][data-path="Clients/Globex.md"] [data-testid="base-cell"][data-column="next_step"]')?.textContent === 'Call on Monday'`, undefined, { timeout: 10_000 })
    if (!/next_step: "?Call on Monday"?/.test(readFileSync(join(vault, 'Clients', 'Globex.md'), 'utf8'))) throw new Error('The text cell did not reach the file.')

    // A date cell: last contact set to today; the row moves to the top. Escape leaves a cell alone.
    await globex.locator('[data-testid="base-cell"][data-column="last_contact"]').click()
    const date = page.getByTestId('base-cell-input')
    await date.waitFor()
    await date.fill('2026-12-01')
    await page.keyboard.press('Enter')
    await page.waitForFunction(`document.querySelector('[data-testid="base-open"]')?.textContent === 'Globex'`, undefined, { timeout: 10_000 })
    if (!/last_contact: "?2026-12-01"?/.test(readFileSync(join(vault, 'Clients', 'Globex.md'), 'utf8'))) throw new Error('The date cell did not reach the file.')
    await page.locator('[data-testid="base-row"][data-path="Clients/Acme.md"] [data-testid="base-cell"][data-column="value"]').click()
    await page.getByTestId('base-cell-input').fill('9999')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
    if (!readFileSync(join(vault, 'Clients', 'Acme.md'), 'utf8').includes('value: 1200')) throw new Error('Escape changed the note.')
    await capture(app, page, 'clients-edited-1600x900.png')

    // The cards view groups by status; the name opens the note.
    await page.getByTestId('base-view').nth(1).click()
    await page.getByTestId('base-group').first().waitFor()
    const groups = await page.locator('[data-testid="base-group"] .group-title').allInnerTexts()
    if (!groups.some((label) => label.startsWith('active')) || !groups.some((label) => label.startsWith('lead'))) throw new Error(`Groups: ${groups.join(' | ')}`)
    await page.getByTestId('base-view').nth(0).click()
    await page.locator('[data-testid="base-open"]', { hasText: 'Acme' }).click()
    await page.locator('[data-testid="note"]', { hasText: 'Acme' }).waitFor({ timeout: 10_000 })
    console.log('stage 28 e2e ok')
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
