import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const fakeScript = join(repoRoot, 'tests', 'support', 'fake-app-server.mjs')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-4')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))
const BRIEF = '# Brief\n\nStatus: draft\n'

const sizes = [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
] as const

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-codex-e2e-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const control = join(root, 'control.json')
  writeVault(vault)
  writeFileSync(join(vault, 'Notes', 'brief.md'), BRIEF)
  writeControl(control, { loggedIn: true, mode: 'hold' })
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch(support, vault, control)
    app = opened.app
    page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('nav-agents').click()
    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-name').fill('Ada')
    await page.getByTestId('helper-role').fill('Editor')
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-screen').waitFor()
    await expectText(page, 'Ada')
    await expectText(page, 'Codex can start from a task')
    for (const size of sizes) await capture(app, page, size, `helper-setup-${size.width}x${size.height}.png`)

    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').filter({ hasText: 'Research market opportunities' }).click()
    await page.getByTestId('peek-expand').click()
    await page.locator('main [data-testid="task-detail"]').waitFor()
    await page.getByTestId('task-helper').click()
    await page.getByTestId('helper-option').filter({ hasText: 'Ada' }).click()
    await page.waitForFunction(() => {
      const button = (globalThis as unknown as { document: { querySelector: (selector: string) => { disabled?: boolean } | null } }).document.querySelector('[data-testid="start-run"]')
      return Boolean(button) && button?.disabled !== true
    })
    await page.getByTestId('add-context').click()
    await page.getByTestId('context-search').fill('brief')
    await page.locator('[data-testid="context-option"][data-path="Notes/brief.md"]').click()
    await page.locator('[data-testid="context-chip"][data-path="Notes/brief.md"]').waitFor()
    await page.getByTestId('start-run').click()
    await page.getByTestId('activity-status').filter({ hasText: 'Working' }).waitFor({ timeout: 15_000 })
    await page.locator('.pill-status').filter({ hasText: 'In progress' }).waitFor({ timeout: 15_000 })
    await expectText(page, 'Research market opportunities')
    await page.locator('[data-region="main"]').evaluate((element) => {
      element.scrollTop = 0
    })
    for (const size of sizes) await capture(app, page, size, `run-activity-${size.width}x${size.height}.png`)
    await page.getByTestId('interrupt-run').click()
    await page.getByTestId('activity-status').filter({ hasText: /Working|Waiting|Unknown/ }).waitFor({ state: 'detached', timeout: 15_000 })
    await page.getByTestId('start-run').waitFor()

    writeControl(control, { loggedIn: true, mode: 'review' })
    await page.getByTestId('start-run').click()
    const review = page.getByTestId('review-diff')
    const showed = await review.waitFor({ timeout: 8_000 }).then(() => true, () => false)
    if (!showed) {
      await page.getByTestId('activity-status').filter({ hasText: /Working|Waiting|Unknown/ }).waitFor({ state: 'detached', timeout: 15_000 })
      await page.getByTestId('start-run').click()
      try {
        await review.waitFor({ timeout: 15_000 })
      } catch (error) {
        const body = await page.locator('body').innerText()
        throw new Error(`${error instanceof Error ? error.message : 'review did not appear'}\n${body}`)
      }
    }
    if (readFileSync(join(vault, 'Notes', 'brief.md'), 'utf8') !== BRIEF) throw new Error('The note changed before it was accepted.')
    await expectText(page, 'Status: ready')
    await page.getByTestId('accept-proposal').evaluate((element) => {
      const node = element as unknown as { scrollIntoView: (options: { block: string }) => void }
      node.scrollIntoView({ block: 'center' })
    })
    for (const size of sizes) await capture(app, page, size, `review-diff-${size.width}x${size.height}.png`)
    const pill = await page.locator('.pill-status').first().innerText()
    if (pill !== 'Review') throw new Error(`The task was "${pill}" instead of Review.`)
    await page.getByTestId('accept-proposal').click()
    await waitForFile(join(vault, 'Notes', 'brief.md'), '# Brief\n\nStatus: ready\n')
    if ((await page.locator('.pill-status').first().innerText()) === 'Done') throw new Error('Accept marked the task done.')

    writeControl(control, { loggedIn: false, mode: 'complete' })
    await page.getByTestId('start-run').click()
    await page.getByTestId('run-error').filter({ hasText: 'not signed in' }).first().waitFor({ timeout: 15_000 })
    if ((await page.locator('.pill-status').first().innerText()) === 'Done') throw new Error('A signed-out start marked the task done.')
    for (const size of sizes) await capture(app, page, size, `error-login-${size.width}x${size.height}.png`)

    writeControl(control, { loggedIn: true, mode: 'crash' })
    await page.getByTestId('start-run').click()
    await page.getByTestId('run-error').filter({ hasText: 'not marked done' }).first().waitFor({ timeout: 15_000 })
    if ((await page.locator('.pill-status').first().innerText()) === 'Done') throw new Error('A crashed run marked the task done.')
    for (const size of sizes) await capture(app, page, size, `error-crash-${size.width}x${size.height}.png`)

    writeControl(control, { loggedIn: true, mode: 'hold' })
    await page.getByTestId('start-run').click()
    await page.getByTestId('activity-status').filter({ hasText: 'Working' }).waitFor({ timeout: 15_000 })
    const pid = app.process().pid
    if (!pid) throw new Error('The app process has no pid.')
    process.kill(pid, 'SIGKILL')
    app = null
    page = null
    await new Promise((resolve) => setTimeout(resolve, 500))

    const reopened = await launch(support, null, control)
    app = reopened.app
    page = reopened.page
    await page.getByTestId('activity-status').filter({ hasText: 'Unknown' }).waitFor({ timeout: 15_000 })
    const label = await page.getByTestId('activity-status').innerText()
    if (label === 'Idle') throw new Error('A run lost at restart was shown as Idle.')
    for (const size of sizes) await capture(app, page, size, `unknown-${size.width}x${size.height}.png`)
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').filter({ hasText: 'Research market opportunities' }).click()
    await page.getByTestId('peek-expand').click()
    await page.getByTestId('leave-run').click()
    await page.getByTestId('activity-status').filter({ hasText: /Working|Waiting|Unknown/ }).waitFor({ state: 'detached', timeout: 15_000 })
    if (readFileSync(join(vault, 'Notes', 'brief.md'), 'utf8') !== '# Brief\n\nStatus: ready\n') {
      throw new Error('Leaving the unknown run changed the accepted note.')
    }
  } finally {
    await app?.close().catch(() => undefined)
  }
}

// The brief sits in the fixture's Notes folder: a separate notes/ folder would be the same folder on a case-insensitive Mac disk.
const BRIEF_DIFF = '--- a/Notes/brief.md\n+++ b/Notes/brief.md\n@@ -1,3 +1,3 @@\n # Brief\n \n-Status: draft\n+Status: ready\n'

function writeControl(path: string, value: { loggedIn: boolean; mode: string }): void {
  writeFileSync(path, JSON.stringify({ ...value, diff: BRIEF_DIFF }))
}

async function waitForFile(path: string, expected: string): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    if (readFileSync(path, 'utf8') === expected) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`The note was not updated. It is: ${readFileSync(path, 'utf8')}`)
}

async function launch(support: string, pick: string | null, control: string): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RUN_AS_NODE
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_SETTINGS_DIR = support
  processEnv.FLOW_CODEX_COMMAND = process.execPath
  processEnv.FLOW_CODEX_ARGS = JSON.stringify([fakeScript])
  processEnv.FAKE_CONTROL = control
  if (pick) processEnv.FLOW_E2E_PICK = pick
  else delete processEnv.FLOW_E2E_PICK
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, size: { width: number; height: number }, name: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, next) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    win.setContentSize(next.width, next.height)
  }, size)
  await page.waitForFunction(
    (next) => {
      const view = globalThis as unknown as { innerWidth: number; innerHeight: number }
      return Math.abs(view.innerWidth - next.width) <= 4 && Math.abs(view.innerHeight - next.height) <= 4
    },
    size,
  )
  await assertLayout(page, size.width, size.height)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  const bytes = Buffer.from(png, 'base64')
  writeFileSync(join(screenshotDir, name), bytes)
  writeFileSync(join(artifactDir, `stage-4-${name}`), bytes)
}

async function assertLayout(page: Page, width: number, height: number): Promise<void> {
  const boxes = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: { querySelector: (selector: string) => { getBoundingClientRect: () => { x: number; y: number; right: number; bottom: number; width: number; height: number } } | null }
    }
    return ['sidebar', 'main', 'activity'].map((id) => {
      const element = scope.document.querySelector(`[data-region="${id}"]`)
      if (!element) throw new Error(`Missing region ${id}`)
      const rect = element.getBoundingClientRect()
      return { id, x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    })
  })
  const byId = new Map(boxes.map((box) => [box.id, box]))
  const sidebar = byId.get('sidebar')
  const mainRegion = byId.get('main')
  const activity = byId.get('activity')
  if (!sidebar || !mainRegion || !activity) throw new Error(`Missing region box ${JSON.stringify(boxes)}`)
  if (sidebar.right > mainRegion.x + 1) throw new Error(`Sidebar overlaps main ${JSON.stringify(boxes)}`)
  if (mainRegion.right > activity.x + 1) throw new Error(`Main overlaps activity ${JSON.stringify(boxes)}`)
  if (activity.right > width + 4) throw new Error(`Regions leave the ${width}x${height} viewport ${JSON.stringify(boxes)}`)
  if (sidebar.width < 200 || activity.width < 240 || mainRegion.width < 480) {
    throw new Error(`A region collapsed at ${width}x${height} ${JSON.stringify(boxes)}`)
  }
}

async function expectText(page: Page, text: string): Promise<void> {
  const body = await page.locator('body').innerText()
  if (!body.includes(text)) throw new Error(`Missing text: ${text}`)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
