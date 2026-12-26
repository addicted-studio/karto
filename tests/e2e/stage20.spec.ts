/**
 * Stage 20: dark theme. Settings has System / Light / Dark; Dark switches the whole window through the
 * tokens, the choice lands in settings.json and survives a restart, and Light brings the warm greys back.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-20')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage20-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n\nA note with a [[Plan]] link, `code`, and a **bold** word.\n\n> [!warning]\n> A callout.\n')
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

    // A task on the board, marked important, so its ⚡ badge shows in both themes.
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('new-task').click()
    await page.getByTestId('task-title').fill('Ship the dark theme')
    await page.getByTestId('create-task-submit').click()
    await page.getByTestId('task-peek').waitFor()
    await page.getByTestId('task-important').click()
    await page.getByTestId('peek-close').click()

    // Dark from Settings: the root carries data-theme=dark, the background goes dark, the file says so.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('theme-dark').click()
    await page.waitForFunction("document.documentElement.dataset.theme === 'dark'", undefined, { timeout: 10_000 })
    const darkBg = await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()")
    if (darkBg !== '#1b1917') throw new Error(`Dark --bg is ${darkBg}`)
    if (!(await page.getByTestId('theme-dark').getAttribute('aria-pressed'))?.includes('true')) throw new Error('Dark is not pressed.')
    const settings = JSON.parse(readFileSync(join(support, 'settings.json'), 'utf8')) as { theme?: string }
    if (settings.theme !== 'dark') throw new Error(`settings.json theme is ${String(settings.theme)}`)
    await capture(app, page, 'settings-dark-1600x900.png')
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('board').waitFor()
    await capture(app, page, 'board-dark-1600x900.png')
    await page.getByTestId('nav-home').click()
    await page.getByTestId('home').waitFor()
    await page.getByRole('button', { name: 'Hello' }).first().click()
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    await page.waitForTimeout(400)
    await capture(app, page, 'note-dark-1600x900.png')

    // A restart keeps it.
    await app.close()
    app = null
    page = null
    const reopened = await launch({ FLOW_SETTINGS_DIR: support })
    app = reopened.app
    page = reopened.page
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.waitForFunction("document.documentElement.dataset.theme === 'dark'", undefined, { timeout: 10_000 })

    // Light brings the warm greys back.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('theme-light').click()
    await page.waitForFunction("document.documentElement.dataset.theme === 'light'", undefined, { timeout: 10_000 })
    const lightBg = await page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()")
    if (lightBg !== '#f6f4f1') throw new Error(`Light --bg is ${lightBg}`)
    if (!existsSync(join(support, 'settings.json')) || !readFileSync(join(support, 'settings.json'), 'utf8').includes('"theme": "light"')) throw new Error('Light did not land in settings.json.')
    console.log('stage 20 e2e ok')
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
