/**
 * Stage 16: tags and backlinks. The sidebar lists the vault's tags; a chip or a `#tag` in a note runs a tag
 * search that lists the notes carrying it; a note shows the notes that link to it, and a click opens one.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-16')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage16-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'business', 'projects'), { recursive: true })
  writeFileSync(join(vault, 'business', 'projects', 'daisy.md'), '---\ntags: [daisy, macos]\n---\n# Daisy\n\nMeeting capture for the Mac. #work\n')
  writeFileSync(join(vault, '00-MOC.md'), '# Map\n\n- [[business/projects/daisy|Daisy]] is the #work project\n- [[pool]] holds #life\n')
  writeFileSync(join(vault, 'pool.md'), '# Pool\n\nSee [[daisy]] about #work/daisy.\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    // The tag cloud, most used first.
    await page.getByTestId('tags-fold').locator('summary').click()
    const cloud = page.getByTestId('tag-cloud')
    await cloud.waitFor({ timeout: 20_000 })
    const chips = await cloud.getByTestId('tag-chip').allInnerTexts()
    if (!chips[0]?.startsWith('#work')) throw new Error(`The most used tag is not first: ${chips.join(' | ')}`)
    if (!chips.some((chip) => chip.startsWith('#work/daisy'))) throw new Error('The nested tag is missing.')

    // A chip searches by tag; the nested tag counts under its parent.
    await cloud.locator('[data-tag="work"]').click()
    if ((await page.getByTestId('search-input').inputValue()) !== '#work') throw new Error('The chip did not fill the search.')
    await page.getByTestId('knowledge').getByText('Pool', { exact: true }).waitFor({ timeout: 10_000 })
    const hits = await page.getByTestId('knowledge').innerText()
    if (!hits.includes('Daisy') || !hits.includes('Map')) throw new Error(`The tag search missed a note: ${hits}`)
    await capture(app, page, 'tag-search-1600x900.png')
    await cloud.locator('[data-tag="work"]').click()
    if ((await page.getByTestId('search-input').inputValue()) !== '') throw new Error('The chip did not clear the search.')

    // A note shows who links to it; the entry opens that note.
    await page.locator('[data-entry="business"]').click()
    await page.locator('[data-entry="projects"]').click()
    await page.locator('[data-entry="daisy.md"]').click()
    await page.getByTestId('note-text').waitFor()
    const backlinks = page.getByTestId('backlinks')
    await backlinks.waitFor({ timeout: 10_000 })
    const listed = await backlinks.getByTestId('backlink').allInnerTexts()
    if (listed.length !== 2) throw new Error(`Expected two linking notes, saw ${listed.length}: ${listed.join(' | ')}`)
    if (!listed.some((item) => item.includes('Map') && item.includes('[[business/projects/daisy|Daisy]]'))) throw new Error(`The Map backlink lacks its line: ${listed.join(' | ')}`)
    await capture(app, page, 'backlinks-1600x900.png')
    await backlinks.locator('[data-path="pool.md"] .backlink-title').click()
    await waitForTitle(page, 'pool')

    // A #tag in the text is a chip that runs the search.
    await page.locator('.cm-content .note-tag').first().click()
    if ((await page.getByTestId('search-input').inputValue()) !== '#work/daisy') throw new Error('Clicking the tag in the note did not search for it.')
    await page.getByTestId('knowledge').getByText('Pool', { exact: true }).waitFor({ timeout: 10_000 })
    console.log('stage 16 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

async function waitForTitle(page: Page, title: string): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if ((await page.getByTestId('note-title').inputValue().catch(() => '')) === title) return
    await page.waitForTimeout(250)
  }
  throw new Error(`The note “${title}” did not open.`)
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
