import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'flow-task-page-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  writeVault(vault)
  const taskPath = join(vault, 'Tasks', 'research-market.md')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch(support, vault)
    app = opened.app
    page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('nav-reviews').waitFor()
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').filter({ hasText: 'Research market opportunities' }).click()
    await page.getByTestId('task-detail').waitFor()
    if (await page.getByTestId('task-save').count()) throw new Error('The task page still has a Save button.')
    if (await page.locator('select').count()) throw new Error('The task page still uses a native select.')
    if (await page.locator('textarea').count()) throw new Error('The task page still uses a raw description box.')
    await page.locator('.note-wiki').filter({ hasText: 'the desk' }).waitFor()
    const beforePicker = await page.locator('[data-region="main"]').innerText()
    if (beforePicker.includes('crlf-obsidian')) throw new Error('The task page lists vault files before Add context is opened.')
    await page.getByTestId('task-meta').filter({ hasText: 'No due date' }).waitFor()
    await page.getByTestId('task-meta').filter({ hasText: 'Updated' }).waitFor()

    await page.getByTestId('task-title').fill('Research market opportunities today')
    await page.getByTestId('task-title').blur()
    await waitForFile(taskPath, 'Research market opportunities today')

    const editor = page.getByTestId('task-body')
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\n\nAutosaved from the task page.')
    await page.getByTestId('task-title').click()
    await waitForFile(taskPath, 'Autosaved from the task page.')

    if (await page.getByTestId('context-option').count()) throw new Error('Context results are visible before a search.')
    await page.getByTestId('add-context').click()
    await page.getByTestId('context-search').fill('plain')
    await page.locator('[data-testid="context-option"][data-path="Notes/plain.md"]').click()
    await page.locator('[data-testid="context-chip"][data-path="Notes/plain.md"]').waitFor()
    if (await page.getByTestId('context-option').count()) throw new Error('The context picker stayed open as a file list.')
    const afterPicker = await page.locator('[data-region="main"]').innerText()
    if (afterPicker.includes('crlf-obsidian')) throw new Error('Attaching one note revealed the rest of the vault.')

    await page.getByTestId('task-more').click()
    await page.getByTestId('show-file').waitFor()
    console.log('task page e2e ok')
  } catch (error) {
    if (page) {
      try {
        await page.screenshot({ path: '/tmp/flow-task-page-failure.png' })
        console.error('Wrote /tmp/flow-task-page-failure.png')
      } catch {
        // The page may already be closed.
      }
    }
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function waitForFile(path: string, needle: string): Promise<void> {
  const started = Date.now()
  let last = ''
  while (Date.now() - started < 8_000) {
    last = readFileSync(path, 'utf8')
    if (last.includes(needle)) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`"${needle}" was not saved.\n${last.slice(0, 500)}`)
}

async function launch(support: string, vault: string): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_SETTINGS_DIR = support
  processEnv.FLOW_E2E_PICK = vault
  const app = await electron.launch({
    executablePath: electronPath,
    args: [mainPath],
    env: processEnv,
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  await page.evaluate(() => {
    const scope = globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }
    return scope.document.fonts.ready
  })
  return { app, page }
}

void main()
