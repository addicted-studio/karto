/**
 * Stage 31: the folder's history and a backup folder. Settings → Backups takes a snapshot on demand; a change
 * made outside Karto shows up as a snapshot version of the note and restores; a chosen backup folder gets the
 * plain files and the history; the history switch is remembered.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-31')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage31-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const backup = join(root, 'backup')
  mkdirSync(join(vault, 'Notes'), { recursive: true })
  mkdirSync(backup)
  writeFileSync(join(vault, 'Notes', 'plain.md'), '# Plain\n\nFirst.\n')
  writeFileSync(join(vault, 'Notes', 'clip.m4a'), Buffer.alloc(512, 1))
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_BACKUP: backup })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })

    // Settings → Backups: no history yet; a snapshot on demand makes it.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('backups').waitFor()
    await page.getByTestId('backup-status').filter({ hasText: '0 snapshots' }).waitFor({ timeout: 10_000 })
    await page.getByTestId('snapshot-now').click()
    await page.getByTestId('backup-status').filter({ hasText: '1 snapshot ·' }).waitFor({ timeout: 20_000 })
    if (!existsSync(join(vault, '.karto', 'history.git', 'HEAD'))) throw new Error('The history was not made.')
    await capture(app, page, 'backups-1600x900.png')

    // A change made outside Karto: the next snapshot has it, and the note lists it as a version.
    writeFileSync(join(vault, 'Notes', 'plain.md'), '# Plain\n\nSecond.\n')
    await page.waitForTimeout(500)
    await page.getByTestId('snapshot-now').click()
    await page.getByTestId('backup-status').filter({ hasText: '2 snapshots' }).waitFor({ timeout: 20_000 })
    await page.locator('[data-entry="Notes"]').click()
    await page.locator('[data-entry="plain.md"]').click()
    await page.locator('[data-testid="note"]', { hasText: 'Second.' }).waitFor({ timeout: 10_000 })
    await page.getByTestId('note-more').click()
    await page.getByTestId('note-history').click()
    await page.getByTestId('note-history-panel').waitFor()
    const versions = page.getByTestId('history-version').filter({ hasText: 'snapshot' })
    await versions.first().waitFor({ timeout: 10_000 })
    if ((await versions.count()) !== 2) throw new Error(`Snapshot versions listed: ${await versions.count()}`)
    await versions.nth(1).click()
    await page.getByTestId('history-previous').filter({ hasText: 'First.' }).waitFor({ timeout: 10_000 })
    await capture(app, page, 'snapshot-version-1600x900.png')
    await page.getByTestId('restore-version').click()
    await page.getByText('Restored').waitFor({ timeout: 10_000 })
    await page.waitForTimeout(500)
    const restored = readFileSync(join(vault, 'Notes', 'plain.md'), 'utf8')
    if (!restored.includes('First.') || restored.includes('Second.')) throw new Error(`Restore from the snapshot is off:\n${restored}`)

    // A backup folder: the plain files and the history land there; media does not.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('backup-choose').click()
    await page.getByTestId('backup-folder').filter({ hasText: backup }).waitFor({ timeout: 20_000 })
    await page.getByTestId('backup-last').filter({ hasText: 'Last backup' }).waitFor({ timeout: 10_000 })
    if ((await page.getByTestId('backup-last').innerText()).includes('never')) throw new Error('The backup did not run on choosing the folder.')
    if (!readFileSync(join(backup, 'Karto', 'Notes', 'plain.md'), 'utf8').includes('First.')) throw new Error('The backup folder lacks the restored note.')
    if (existsSync(join(backup, 'Karto', 'Notes', 'clip.m4a'))) throw new Error('Media went into the backup.')
    if (!existsSync(join(backup, 'Karto history.git', 'HEAD'))) throw new Error('The history was not pushed to the backup.')
    await capture(app, page, 'backup-folder-1600x900.png')

    // The history switch is remembered.
    await page.getByTestId('history-toggle').click()
    await page.waitForTimeout(500)
    const settings = JSON.parse(readFileSync(join(support, 'backup.json'), 'utf8')) as { history?: boolean; folder?: string | null }
    if (settings.history !== false || settings.folder !== backup) throw new Error(`backup.json: ${JSON.stringify(settings)}`)
    await page.getByTestId('backup-clear').click()
    await page.getByTestId('backup-last').filter({ hasText: 'No backup folder yet' }).waitFor({ timeout: 10_000 })
    console.log('stage 31 e2e ok')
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
