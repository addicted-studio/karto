/**
 * Stage 15: writing without marks. Bold stays bold with the cursor inside it; typing inside keeps the marks
 * in the file; Backspace at the end of a bold word removes both `**`; Alt-click shows a block's source and
 * Cmd-E hides it again; Enter continues a list.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-15')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage15-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  const notePath = join(vault, 'Draft.md')
  writeFileSync(notePath, '---\ntype: note\n---\n# Draft\n\nSome **bold words** here and [[Other]] too.\n\n> [!warning] Pricing\n> Compare first.\n\n- first item\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[console error]', message.text())
    })
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Draft.md"]').waitFor()
    await page.locator('[data-entry="Draft.md"]').click()
    await page.getByTestId('note-text').waitFor()
    await page.waitForTimeout(400)
    const content = page.locator('.cm-content')
    const shown = async (): Promise<string> => content.innerText()

    // Click into the bold words: no marks show, on this line or anywhere.
    await content.locator('.cm-line', { hasText: 'bold words' }).click({ position: { x: 150, y: 10 } })
    await page.waitForTimeout(200)
    let text = await shown()
    if (text.includes('**') || text.includes('# Draft') || text.includes('[[') || text.includes('[!warning]')) throw new Error(`Marks showed with the cursor in the text:\n${text}`)
    await capture(app, page, 'hidden-1600x900.png')

    // Typing inside the bold run keeps it bold in the file. Cmd-Left goes to the line start; one ArrowRight
    // steps over the hidden `**` as a whole.
    const boldLine = content.locator('.cm-line', { hasText: 'bold words' })
    await boldLine.click({ position: { x: 150, y: 10 } })
    await page.keyboard.press('Meta+ArrowLeft')
    for (let step = 0; step < 'Some '.length; step += 1) await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.type('very ')
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    let file = readFileSync(notePath, 'utf8')
    if (!file.includes('**very bold words**')) throw new Error(`Typing inside bold did not keep the marks: ${file}`)

    // A link is editable text with hidden brackets: step into it from the right and type.
    await page.keyboard.press('Meta+ArrowRight')
    for (let step = 0; step < ' too.'.length + 1; step += 1) await page.keyboard.press('ArrowLeft')
    await page.keyboard.type('s')
    await page.waitForTimeout(900)
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    file = readFileSync(notePath, 'utf8')
    if (!file.includes('[[Others]]')) throw new Error(`Typing inside the link did not edit its target: ${file}`)
    // Backspace right after the link turns it into plain text.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(900)
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    file = readFileSync(notePath, 'utf8')
    if (file.includes('[[') || !file.includes('and Others too.')) throw new Error(`Backspace did not unwrap the link: ${file}`)

    // Backspace right after the bold run removes both marks, leaving the words.
    await page.keyboard.press('Meta+ArrowRight')
    for (let step = 0; step < ' too.'.length + 'Others'.length + ' here and '.length; step += 1) await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Backspace')
    await page.waitForTimeout(900)
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    file = readFileSync(notePath, 'utf8')
    if (file.includes('**')) throw new Error(`Backspace left a stray mark: ${file}`)
    if (!file.includes('Some very bold words here')) throw new Error(`Backspace lost text: ${file}`)

    // Alt-click shows the callout's source; Cmd-E hides it again.
    const callout = content.locator('.cm-line', { hasText: 'Compare first.' })
    await callout.click({ modifiers: ['Alt'], position: { x: 40, y: 10 } })
    await page.waitForTimeout(200)
    text = await shown()
    if (!text.includes('> Compare first.')) throw new Error(`Alt-click did not show the quote mark:\n${text}`)
    await capture(app, page, 'revealed-1600x900.png')
    await page.keyboard.press('Meta+e')
    await page.waitForTimeout(200)
    text = await shown()
    if (text.includes('> Compare first.')) throw new Error('Cmd-E did not hide the source again.')

    // Enter at the end of a list item continues the list.
    await content.locator('.cm-line', { hasText: 'first item' }).click({ position: { x: 120, y: 10 } })
    await page.keyboard.press('Meta+ArrowRight')
    await page.keyboard.type('X')
    await page.keyboard.press('Enter')
    await page.keyboard.type('second item')
    await page.waitForTimeout(900)
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    file = readFileSync(notePath, 'utf8')
    if (!/- first itemX\n- second item/.test(file)) throw new Error(`Enter did not continue the list: ${file}`)
    console.log('stage 15 e2e ok')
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
