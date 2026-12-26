import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-3')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-knowledge-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  writeVault(vault)
  const obsidianBefore = lstatSync(join(vault, '.obsidian', 'app.json'), { bigint: true }).mtimeNs
  const researchBefore = readFileSync(join(vault, 'Tasks', 'research-market.md'))
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Notes"]').waitFor()
    await page.getByRole('button', { name: 'Expand Notes' }).click()
    await page.locator('.search input').fill('Callout')
    await page.getByText('crlf-obsidian').waitFor({ timeout: 15_000 })
    await capture(app, page, 'search-1600x900.png')
    if (await page.locator('body').innerText().then((text) => text.includes('hidden.md'))) {
      throw new Error('Search showed a file inside .obsidian.')
    }
    await page.locator('.search input').fill('')
    await page.locator('[data-entry="plain.md"]').waitFor()

    await page.locator('[data-entry="plain.md"]').click()
    await page.getByTestId('note-text').waitFor()
    await page.getByText('A plain note.').waitFor()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Edited in Karto.')
    await page.keyboard.press('Enter')
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5_000 })
    await capture(app, page, 'editor-1600x900.png')
    const plain = readFileSync(join(vault, 'Notes', 'plain.md'), 'utf8')
    if (!plain.includes('Edited in Karto.')) throw new Error(`The save did not reach the note: ${plain}`)
    if (readdirSync(vault).includes('.karto')) throw new Error('Saving a note created .flow.')
    if (lstatSync(join(vault, '.obsidian', 'app.json'), { bigint: true }).mtimeNs !== obsidianBefore) {
      throw new Error('Saving a note changed the Obsidian config mtime.')
    }
    if (!readFileSync(join(vault, 'Tasks', 'research-market.md')).equals(researchBefore)) {
      throw new Error('Saving a note rewrote a task.')
    }

    await page.locator('[data-entry="заметка.md"]').click()
    await page.getByText('Заметка с café').waitFor()
    writeFileSync(join(vault, 'Notes', 'заметка.md'), 'Updated from outside.\n')
    await page.getByText('Updated from outside.').waitFor({ timeout: 8_000 })

    await page.locator('.cm-content').click()
    await page.keyboard.type(' Local sentence.')
    writeFileSync(join(vault, 'Notes', 'заметка.md'), 'Disk won the race.\n')
    await page.getByTestId('note-external').waitFor({ timeout: 8_000 })
    const conflict = await page.getByTestId('note-external').innerText()
    if (!conflict.includes('Disk won the race.')) throw new Error(`Disk text missing: ${conflict}`)
    if (!conflict.includes('Local sentence.')) throw new Error(`Local text missing: ${conflict}`)
    const raced = readFileSync(join(vault, 'Notes', 'заметка.md'), 'utf8')
    if (raced.includes('Local sentence.')) throw new Error('Karto wrote the local sentence over the external edit.')
    await capture(app, page, 'conflict-1600x900.png')
    await page.getByTestId('note-external').getByTestId('keep-disk').click()
    await page.getByTestId('note-external').waitFor({ state: 'hidden' })
    if (readFileSync(join(vault, 'Notes', 'заметка.md'), 'utf8') !== 'Disk won the race.\n') {
      throw new Error('Keep the file on disk changed the file.')
    }

    await page.locator('[data-entry="plain.md"]').click()
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(' Second save.')
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5_000 })
    await page.getByTestId('note-more').click()
    await page.getByTestId('note-history').click()
    await page.getByTestId('note-history-panel').waitFor()
    await page.getByTestId('history-version').first().click()
    await page.getByTestId('history-previous').waitFor()
    await capture(app, page, 'history-1600x900.png')
    await page.getByTestId('restore-version').click()
    await page.getByText('Restored').waitFor()
    const restored = readFileSync(join(vault, 'Notes', 'plain.md'), 'utf8')
    if (!restored.includes('Edited in Karto.')) throw new Error(`Restore did not bring back the previous text: ${restored}`)
    if (restored.includes('Second save.')) throw new Error('Restore left the newer sentence in place.')
    console.log('knowledge e2e ok')
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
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
