/**
 * Stage 19: getting started. Home shows five steps that tick themselves from what is true in the folder; a
 * Notion export imports into Notion/ with clean names; the guide for agents lands in the folder; Hide puts
 * the checklist away and the sidebar row with it.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-19')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage19-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  // A Notion export the way Notion makes one: a top folder, pages and a folder with 32-hex ids in the names.
  const exportRoot = join(root, 'export', 'Workspace 0123456789abcdef0123456789abcdef')
  mkdirSync(join(exportRoot, 'Projects a1b2c3d4e5f60718293a4b5c6d7e8f90'), { recursive: true })
  writeFileSync(join(exportRoot, 'Weekly plan 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d.md'), '# Weekly plan\n\nFrom Notion. See [Daisy](Projects%20a1b2c3d4e5f60718293a4b5c6d7e8f90/Daisy%20fedcba9876543210fedcba9876543210.md) and [elsewhere](https://www.notion.so/Gone-00000000000000000000000000000000).\n')
  writeFileSync(join(exportRoot, 'Projects a1b2c3d4e5f60718293a4b5c6d7e8f90', 'Daisy fedcba9876543210fedcba9876543210.md'), '# Daisy\n')
  writeFileSync(join(exportRoot, 'Projects a1b2c3d4e5f60718293a4b5c6d7e8f90', 'table.csv'), 'a,b\n1,2\n')
  writeFileSync(join(root, 'export', '.DS_Store'), '')
  const zip = join(root, 'notion.zip')
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', join(root, 'export'), zip])
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_ZIP: zip, FLOW_E2E_TOUR: '1' })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    const setup = page.getByTestId('setup')
    await setup.waitFor({ timeout: 20_000 })
    await page.getByTestId('tour-skip').click()

    // The notes step is done (the folder has a note); the rest are not.
    await setup.locator('[data-testid="setup-step"][data-done="true"]').first().waitFor({ timeout: 10_000 })
    const doneAtStart = await setup.locator('[data-testid="setup-step"][data-done="true"]').allInnerTexts()
    if (doneAtStart.length !== 1 || !doneAtStart[0]?.includes('Bring your notes')) throw new Error(`Unexpected steps done at start: ${doneAtStart.join(' | ')}`)
    if (!(await page.getByTestId('setup-progress').innerText()).includes('1 of 4')) throw new Error('The sidebar row does not show 1 of 4.')
    await capture(app, page, 'checklist-1600x900.png')

    // The Notion export imports with clean names, under Notion/.
    await page.getByTestId('setup-open-notes').click()
    await page.getByTestId('setup-notion').click()
    await page.getByTestId('setup-note').waitFor({ timeout: 20_000 })
    const noteText = await page.getByTestId('setup-note').innerText()
    if (!noteText.includes('3 files') || !noteText.includes('1 link')) throw new Error(`Unexpected import note: ${noteText}`)
    const plan = join(vault, 'Notion', 'Workspace', 'Weekly plan.md')
    if (!existsSync(plan) || !readFileSync(plan, 'utf8').includes('From Notion.')) throw new Error(`The plan did not land clean: ${readdirSync(join(vault, 'Notion')).join(', ')}`)
    const planText = readFileSync(plan, 'utf8')
    if (!planText.includes('See [[Notion/Workspace/Projects/Daisy]] and')) throw new Error(`The link between pages was not rewritten:\n${planText}`)
    if (!planText.includes('[elsewhere](https://www.notion.so/Gone-00000000000000000000000000000000)')) throw new Error(`A link to a page outside the export was changed:\n${planText}`)
    if (!existsSync(join(vault, 'Notion', 'Workspace', 'Projects', 'Daisy.md'))) throw new Error('The nested page did not land clean.')
    if (!existsSync(join(vault, 'Notion', 'Workspace', 'Projects', 'table.csv'))) throw new Error('The csv was dropped.')

    // Making a task ticks the task step by itself.
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('new-task').click()
    await page.getByTestId('task-title').fill('First task')
    await page.getByTestId('create-task-submit').click()
    await page.getByTestId('task-peek').waitFor()
    await page.getByTestId('peek-close').click()
    await page.getByTestId('nav-home').click()
    await setup.locator('[data-testid="setup-step"][data-step="task"][data-done="true"]').waitFor({ timeout: 10_000 })
    if (!(await page.getByTestId('setup-progress').innerText()).includes('2 of 4')) throw new Error('The sidebar row did not move to 2 of 4.')
    await capture(app, page, 'progress-1600x900.png')

    // The rules are written right here, and become a note the agents read.
    await page.getByTestId('setup-open-rules').click()
    await page.getByTestId('rules-save').click()
    await setup.locator('[data-testid="setup-step"][data-step="rules"][data-done="true"]').waitFor({ timeout: 10_000 })
    if (!readFileSync(join(vault, 'AGENTS.md'), 'utf8').startsWith('# How to work in my Karto')) throw new Error('The rules did not land in the folder.')

    // Hide puts the checklist and the row away, and they stay away after a restart.
    await page.getByTestId('setup-hide').click()
    await setup.waitFor({ state: 'detached' })
    await page.getByTestId('setup-progress').waitFor({ state: 'detached' })
    await app.close()
    app = null
    page = null
    const reopened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_TOUR: '1' })
    app = reopened.app
    page = reopened.page
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.waitForTimeout(800)
    if (await page.getByTestId('setup').count()) throw new Error('The checklist came back after Hide.')
    // Settings brings it back.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('show-setup').click()
    await page.getByTestId('setup').waitFor({ timeout: 10_000 })
    console.log('stage 19 e2e ok')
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
