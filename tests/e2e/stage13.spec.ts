/**
 * Stage 13: a project's icon. An emoji replaces the folder glyph in the sidebar and on the board; an image file
 * is copied into `.karto/icons/` and shown; Remove brings the folder glyph back.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-13')

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage13-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  const iconSource = join(root, 'Daisy logo.png')
  writeFileSync(iconSource, PNG)
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_ICON: iconSource })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('new-project').waitFor()
    await page.getByTestId('new-project').click()
    await page.getByTestId('project-name').fill('Daisy')
    await page.getByTestId('create-project-submit').click()
    await page.getByTestId('project-title').waitFor()

    // The name edits in place: type into the heading, Enter, the sidebar follows.
    await page.getByTestId('project-title').fill('Daisy Mac')
    await page.keyboard.press('Enter')
    await page.getByTestId('nav-project').filter({ hasText: 'Daisy Mac' }).waitFor({ timeout: 10_000 })
    await page.getByTestId('project-title').fill('Daisy')
    await page.keyboard.press('Enter')
    await page.getByTestId('nav-project').filter({ hasText: /^Daisy$/ }).waitFor({ timeout: 10_000 })

    // Emoji, from the icon beside the heading.
    await page.getByTestId('project-icon-trigger').click()
    await page.getByTestId('project-icon-dialog').waitFor()
    await page.getByTestId('project-emoji').fill('ab')
    if (!(await page.getByTestId('project-emoji-save').isDisabled())) throw new Error('Two letters were accepted as an emoji.')
    await page.getByTestId('project-emoji').fill('🌼')
    await page.getByTestId('project-emoji-save').click()
    await page.getByTestId('project-icon-dialog').waitFor({ state: 'hidden' })
    const navIcon = page.getByTestId('nav-project').filter({ hasText: 'Daisy' }).getByTestId('project-icon')
    await navIcon.waitFor()
    if ((await navIcon.innerText()) !== '🌼') throw new Error('The sidebar does not show the emoji.')
    await page.getByTestId('project-icon-trigger').getByTestId('project-icon').waitFor()
    await capture(app, page, 'emoji-1600x900.png')

    // Image, through the dialog's test hook.
    await page.getByTestId('project-icon-trigger').click()
    await page.getByTestId('project-icon-upload').click()
    await page.getByTestId('project-icon-dialog').waitFor({ state: 'hidden' })
    await page.getByTestId('nav-project').filter({ hasText: 'Daisy' }).locator('img[data-kind="image"]').waitFor()
    const icons = readdirSync(join(vault, '.karto', 'icons'))
    if (icons.length !== 1 || !icons[0]?.endsWith('.png')) throw new Error(`Unexpected icon files: ${icons.join(', ')}`)
    if (!readFileSync(join(vault, '.karto', 'icons', icons[0] ?? '')).equals(PNG)) throw new Error('The icon file differs from the source.')
    const projects = JSON.parse(readFileSync(join(vault, '.karto', 'projects.json'), 'utf8')) as { projects: Array<{ icon: { kind: string; file?: string } | null }> }
    if (projects.projects[0]?.icon?.kind !== 'image') throw new Error('projects.json does not record the image icon.')
    await capture(app, page, 'image-1600x900.png')

    // Remove.
    await page.getByTestId('project-icon-trigger').click()
    await page.getByTestId('project-icon-remove').click()
    await page.getByTestId('project-icon-dialog').waitFor({ state: 'hidden' })
    await page.getByTestId('nav-project').filter({ hasText: 'Daisy' }).getByTestId('project-icon').waitFor({ state: 'hidden' })
    console.log('stage 13 e2e ok')
  } catch (error) {
    try {
      console.error('vault:', readdirSync(vault), '.flow:', readdirSync(join(vault, '.karto')), 'projects:', readFileSync(join(vault, '.karto', 'projects.json'), 'utf8'))
    } catch (listError) {
      console.error('listing failed', listError)
    }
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
