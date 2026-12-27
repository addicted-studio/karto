import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-6')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))

const RESEARCH = 'Research market opportunities'
const CRLF = 'CRLF task'
const SUMMARY = 'Write a summary'

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage6-e2e-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const control = join(root, 'control.json')
  writeVault(vault)
  writeFileSync(join(vault, 'Tasks', 'write-summary.md'), summaryTask())
  writeControl(control, 'release')
  let app: ElectronApplication | null = null
  try {
    const opened = await launch(support, vault, control)
    app = opened.app
    const page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    // Claude is offered with an honest note and asks for the user's own API key.
    await page.getByTestId('nav-agents').click()
    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-connection').selectOption('claude')
    await page.getByTestId('helper-connection-note').filter({ hasText: 'your own Anthropic API key' }).waitFor()
    await page.getByTestId('claude-key-input').waitFor()
    await page.getByTestId('helper-parallel').waitFor()
    await page.getByTestId('helper-auto-pickup').waitFor()
    if (await page.getByTestId('helper-auto-pickup').isChecked()) throw new Error('Auto pickup was on by default.')
    await capture(app, page, 'claude-helper-1280x800.png')
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-name').fill('Ada')
    await page.getByTestId('helper-role').fill('Editor')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-screen').waitFor()
    await page.getByTestId('helper-limits').filter({ hasText: 'one task at a time' }).waitFor()

    await page.getByTestId('nav-agents').click()

    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-name').fill('Bo')
    await page.getByTestId('helper-role').fill('Researcher')
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-screen').filter({ hasText: 'Bo' }).waitFor()

    // Ada starts one task. A second task for Ada waits in the queue.
    await startTask(page, RESEARCH, 'Ada')
    await card(page, 'Ada').filter({ hasText: 'Working' }).waitFor({ timeout: 15_000 })
    await startTask(page, CRLF, 'Ada')
    await page.getByTestId('run-queued').filter({ hasText: 'Waiting in the queue for Ada' }).waitFor({ timeout: 15_000 })
    await page.getByTestId('interrupt-run').filter({ hasText: 'Remove from queue' }).waitFor()
    await card(page, 'Ada').filter({ hasText: '1 waiting in the queue' }).waitFor({ timeout: 15_000 })

    // Bo works on another task at the same time.
    await startTask(page, SUMMARY, 'Bo')
    await card(page, 'Bo').filter({ hasText: 'Working' }).waitFor({ timeout: 15_000 })
    await card(page, 'Ada').filter({ hasText: 'Working' }).waitFor()
    await capture(app, page, 'two-helpers-queue-1280x800.png')
    await capture(app, page, 'two-helpers-queue-1600x900.png', { width: 1600, height: 900 })

    // Stopping Bo does not stop Ada.
    await page.getByTestId('interrupt-run').filter({ hasText: 'Stop' }).click()
    await card(page, 'Bo').filter({ hasText: 'Working' }).waitFor({ state: 'detached', timeout: 15_000 })
    await new Promise((resolve) => setTimeout(resolve, 300))
    if (!(await card(page, 'Ada').innerText()).includes('Working')) throw new Error('Stopping Bo stopped Ada too.')

    // Ada finishes and picks up the queued task on her own.
    writeControl(control, 'complete')
    await card(page, 'Ada').filter({ hasText: 'Working' }).waitFor({ state: 'detached', timeout: 20_000 })
    await openTask(page, CRLF)
    await page.getByTestId('start-run').waitFor({ timeout: 15_000 })
    if (await page.getByTestId('run-queued').count() > 0) throw new Error('The queued task never left the queue.')
    await page.locator('.pill-status').filter({ hasText: 'Review' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'queue-done-1280x800.png')
    console.log('stage 6 e2e ok')
  } finally {
    await app?.close().catch(() => undefined)
  }
}

function card(page: Page, helper: string) {
  return page.locator(`[data-testid="activity-card"][data-helper="${helper}"]`)
}

async function openTask(page: Page, title: string): Promise<void> {
  await page.getByTestId('nav-all-tasks').click()
  await page.getByTestId('task-card').filter({ hasText: title }).first().click()
  await page.getByTestId('peek-expand').click()
  await page.locator('main [data-testid="task-detail"]').waitFor()
}

async function startTask(page: Page, title: string, helper: string): Promise<void> {
  await openTask(page, title)
  await page.getByTestId('task-helper').click()
  await page.getByTestId('helper-option').filter({ hasText: helper }).click()
  await page.waitForFunction(() => {
    const button = (globalThis as unknown as { document: { querySelector: (selector: string) => { disabled?: boolean } | null } }).document.querySelector('[data-testid="start-run"]')
    return Boolean(button) && button?.disabled !== true
  })
  await page.getByTestId('start-run').click()
}

function summaryTask(): string {
  return [
    '---',
    'flow:',
    '  schema: 1',
    '  kind: task',
    '  id: "55555555-5555-4555-8555-555555555555"',
    `  title: "${SUMMARY}"`,
    '  area: work',
    '  project_id: null',
    '  status: backlog',
    '  assignee_id: null',
    '  priority: normal',
    '  due_date: null',
    '  created_at: "2026-11-01T09:00:00Z"',
    '  updated_at: "2026-11-01T09:00:00Z"',
    '  completed_at: null',
    '---',
    '',
    'Summarize the market notes.',
    '',
  ].join('\n')
}

function writeControl(path: string, mode: string): void {
  writeFileSync(path, JSON.stringify({ loggedIn: true, mode }))
}

async function launch(support: string, pick: string, control: string): Promise<{ app: ElectronApplication; page: Page }> {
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
  processEnv.FLOW_E2E_PICK = pick
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, name: string, size = { width: 1280, height: 800 }): Promise<void> {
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
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  const bytes = Buffer.from(png, 'base64')
  writeFileSync(join(screenshotDir, name), bytes)
  writeFileSync(join(artifactDir, `stage-6-${name}`), bytes)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
