/**
 * Stage 23: epics. A task can be part of another; the parent shows its subtasks with progress and a box to add
 * one; a subtask's card says what it is part of; the parent's card counts done subtasks; the file carries
 * parent_id.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-23')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage23-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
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

    // The epic, then two subtasks from inside it.
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('new-task').click()
    await page.getByTestId('task-title').fill('Design refresh')
    await page.getByTestId('create-task-submit').click()
    await page.getByTestId('task-peek').waitFor()
    await page.getByTestId('subtask-start').click()
    await page.getByTestId('subtask-title').fill('New icons')
    await page.getByTestId('subtask-add').click()
    await page.getByTestId('subtask-row').first().waitFor({ timeout: 10_000 })
    await page.getByTestId('subtask-title').fill('New palette')
    await page.keyboard.press('Enter')
    await page.locator('[data-testid="subtask-row"]').nth(1).waitFor({ timeout: 10_000 })
    if ((await page.getByTestId('subtasks-count').innerText()) !== '0/2') throw new Error(`Count after two subtasks: ${await page.getByTestId('subtasks-count').innerText()}`)

    // The files: the subtasks carry parent_id of the epic.
    const files = readdirSync(join(vault, 'Tasks')).map((name) => readFileSync(join(vault, 'Tasks', name), 'utf8'))
    const epicId = /id: "([^"]+)"\n  title: "Design refresh"/.exec(files.find((text) => text.includes('title: "Design refresh"')) ?? '')?.[1]
    if (!epicId) throw new Error('No epic file.')
    if (files.filter((text) => text.includes(`parent_id: "${epicId}"`)).length !== 2) throw new Error('The subtasks do not carry parent_id.')

    // The board: the epic's card counts 0/2, a subtask's card says what it is part of.
    const epicCard = page.locator('[data-testid="task-card"]', { has: page.locator('.task-card-title', { hasText: 'Design refresh' }) }).first()
    if ((await epicCard.getByTestId('card-subtasks').innerText()).trim() !== '☑ 0/2') throw new Error(`Epic chip: ${await epicCard.getByTestId('card-subtasks').innerText()}`)
    const iconsCard = page.locator('[data-testid="task-card"]', { has: page.locator('.task-card-title', { hasText: 'New icons' }) }).first()
    if (!(await iconsCard.getByTestId('card-parent').innerText()).includes('Design refresh')) throw new Error('The subtask card does not name the epic.')
    await capture(app, page, 'epic-1600x900.png')

    // Open a subtask from the list, mark it done, go back to the parent: 1/2.
    await page.getByTestId('subtask-row').first().click()
    await page.getByTestId('subtask-parent').waitFor({ timeout: 10_000 })
    await page.getByTestId('task-status').click()
    await page.getByRole('menuitemradio', { name: 'Done' }).click()
    await page.waitForTimeout(1500)
    await page.getByTestId('subtask-parent').click()
    await page.getByTestId('subtasks-count').filter({ hasText: '1/2' }).waitFor({ timeout: 10_000 })
    if ((await epicCard.getByTestId('card-subtasks').innerText()).trim() !== '☑ 1/2') throw new Error(`Epic chip after done: ${await epicCard.getByTestId('card-subtasks').innerText()}`)

    // The epic cannot be put under its own subtask: the picker does not offer it.
    await page.getByTestId('task-parent').click()
    const offered = await page.getByRole('menuitemradio').allInnerTexts()
    if (offered.some((text) => text.includes('New icons') || text.includes('New palette'))) throw new Error(`The picker offers a subtask as parent: ${offered.join(' | ')}`)
    await page.keyboard.press('Escape')
    await capture(app, page, 'epic-progress-1600x900.png')
    console.log('stage 23 e2e ok')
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
