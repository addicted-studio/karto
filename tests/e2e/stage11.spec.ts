/**
 * Stage 11: what an Obsidian vault needs from the editor. A `[[link]]` opens the note and lands on its heading;
 * `![[note#Heading]]` shows that section; a table is a table until the cursor enters it; selecting text shows the
 * formatting toolbar and Bold wraps the selection; a long note hides its marks once parsed.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-11')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage11-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'business', 'projects'), { recursive: true })
  mkdirSync(join(vault, 'personal'), { recursive: true })
  writeFileSync(join(vault, '00-MOC.md'), [
    '---',
    'type: moc',
    '---',
    '# Map',
    '',
    'Go to [[business/projects/daisy|Daisy]] or [[pool#Открытые]] or [[nowhere-yet]].',
    '',
    '![[pool#Открытые]]',
    '',
    '| Name | Stage |',
    '| --- | --- |',
    '| Daisy | **live** |',
    '| Gear | [[business/projects/gear]] |',
    '',
    'After the table.',
    '',
  ].join('\n'))
  writeFileSync(join(vault, 'business', 'projects', 'daisy.md'), '# Daisy\n\nMeeting capture.\n')
  writeFileSync(join(vault, 'business', 'projects', 'gear.md'), '# Gear\n')
  writeFileSync(join(vault, 'personal', 'pool.md'), [
    '# Pool',
    '',
    'Intro line.',
    '',
    ...Array.from({ length: 80 }, (_, index) => `Filler ${index}.`),
    '',
    '## Открытые',
    '',
    '- [ ] Open one',
    '- [ ] Open two',
    '',
    '## Сделано',
    '',
    '- [x] Done one',
    '',
  ].join('\n'))
  const longBody = Array.from({ length: 6000 }, (_, index) => `### Heading ${index}\n\n**Bold ${index}** and \`code ${index}\` here.\n`).join('\n')
  writeFileSync(join(vault, 'long.md'), `---\ntype: log\n---\n${longBody}`)
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    page.on('console', (message) => {
      if (message.type() === 'error' || message.type() === 'warning') console.error(`[console ${message.type()}]`, message.text())
    })
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="00-MOC.md"]').waitFor()
    await page.locator('[data-entry="00-MOC.md"]').click()
    await page.getByTestId('note-text').waitFor()

    // The embed shows the section of the other note.
    const embed = page.locator('.note-embed-block')
    await embed.waitFor()
    await embed.getByText('Open two').waitFor({ timeout: 10_000 })
    if (await embed.innerText().then((text) => text.includes('Done one'))) throw new Error('The embed went past its section.')

    // The table is a table, edited in place: rows are table rows, pipes are hidden, cells keep inline marks.
    const rows = page.locator('.cm-content .cm-line.cm-table-row')
    await rows.first().waitFor()
    if ((await rows.count()) !== 3) throw new Error(`Expected 3 table rows, saw ${await rows.count()}.`)
    if ((await page.locator('.cm-content').innerText()).includes('| Name')) throw new Error('Table pipes are shown.')
    const liveCell = page.locator('.cm-content .note-cell', { hasText: 'live' }).first()
    if ((await liveCell.innerText()).trim() !== 'live') throw new Error(`The bold cell shows its marks: ${await liveCell.innerText()}`)
    await capture(app, page, 'moc-1600x900.png')

    // Typing in a cell changes that cell in the file; Tab moves to the next cell.
    await page.locator('.cm-content .note-cell', { hasText: 'Daisy' }).first().click()
    await page.keyboard.press('Tab')
    await page.keyboard.type('still ')
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 8_000 })
    await page.waitForTimeout(900)
    if (!readFileSync(join(vault, '00-MOC.md'), 'utf8').includes('| Daisy | still **live** |')) throw new Error(`Tab and typing did not edit the next cell: ${readFileSync(join(vault, '00-MOC.md'), 'utf8')}`)

    // A link in a table cell opens the note.
    await page.locator('.cm-content .note-cell .note-wiki').first().click()
    // Back, then the heading link lands on the heading.
    await page.locator('[data-entry="00-MOC.md"]').click()
    await page.getByTestId('note-text').waitFor()
    await page.locator('.cm-content .note-wiki[data-target="pool#Открытые"]').first().click()
    await waitForTitle(page, 'pool')
    await page.waitForTimeout(500)
    const headingBox = await page.locator('.cm-content .cm-line', { hasText: 'Открытые' }).first().boundingBox()
    const height = Number(await page.evaluate('window.innerHeight'))
    if (!headingBox || headingBox.y < 0 || headingBox.y > height) throw new Error(`pool.md did not scroll to its heading: ${JSON.stringify(headingBox)}`)
    if (await page.getByText('Intro line.').isVisible()) throw new Error('pool.md shows its top, so it did not scroll.')
    await capture(app, page, 'heading-1600x900.png')

    // A link to nothing offers to create the note, and creates it.
    await page.locator('[data-entry="00-MOC.md"]').click()
    await page.getByTestId('note-text').waitFor()
    page.once('dialog', (dialog) => void dialog.accept())
    await page.locator('.cm-content .note-wiki[data-target="nowhere-yet"]').click()
    await page.getByTestId('note-title').waitFor()
    await waitForTitle(page, 'nowhere-yet')
    readFileSync(join(vault, 'nowhere-yet.md'))

    // Selecting text shows the toolbar; Bold wraps the selection and the file gets the marks.
    await page.locator('[data-entry="00-MOC.md"]').click()
    await page.getByTestId('note-text').waitFor()
    await page.locator('.cm-content .cm-line.cm-table-row').first().waitFor()
    await page.waitForTimeout(400)
    const afterLine = page.locator('.cm-content .cm-line', { hasText: 'After the table.' })
    await afterLine.click({ position: { x: 12, y: 10 } })
    // Home and End do not reach the editor from Playwright on macOS; arrows do.
    await page.keyboard.press('Control+End')
    await page.keyboard.press('ArrowUp')
    for (let step = 0; step < 'After the table.'.length; step += 1) await page.keyboard.press('Shift+ArrowRight')
    await page.getByTestId('format-toolbar').waitFor()
    await capture(app, page, 'toolbar-1600x900.png')
    await page.locator('[data-format="bold"]').click()
    await page.getByTestId('format-toolbar').waitFor()
    await page.getByTestId('note-status').filter({ hasText: 'Saved' }).waitFor({ timeout: 5_000 })
    const moc = readFileSync(join(vault, '00-MOC.md'), 'utf8')
    if (!moc.includes('**After the table')) throw new Error(`Bold did not reach the file: ${moc}`)
    // The second change comes right after the first save: the watcher's echo of Karto's own write must not be a conflict.
    await page.locator('[data-format="h2"]').click()
    let headed = false
    for (let attempt = 0; attempt < 40 && !headed; attempt += 1) {
      await page.waitForTimeout(250)
      headed = readFileSync(join(vault, '00-MOC.md'), 'utf8').includes('## **After the table')
    }
    if (!headed) throw new Error(`H2 did not reach the file: ${readFileSync(join(vault, '00-MOC.md'), 'utf8')}`)
    if (await page.getByTestId('note-external').isVisible()) throw new Error("Karto's own save was shown as an external edit.")

    // A long note hides its marks once the parser catches up, without a click.
    await page.locator('[data-entry="long.md"]').click()
    await page.getByTestId('note-text').waitFor()
    await page.waitForTimeout(1500)
    const visible = await page.locator('.cm-content').innerText()
    const shownMarks = (visible.match(/\*\*Bold/g) ?? []).length
    if (shownMarks > 0) throw new Error(`Marks still shown in the long note: ${shownMarks} bold marks visible.`)
    if (!visible.includes('Bold 0') || !visible.includes('Heading 0')) throw new Error('The long note did not render.')
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
    let tailMarks = Number.MAX_SAFE_INTEGER
    for (let attempt = 0; attempt < 20 && tailMarks > 1; attempt += 1) {
      await page.waitForTimeout(250)
      tailMarks = ((await page.locator('.cm-content').innerText()).match(/### Heading/g) ?? []).length
    }
    if (tailMarks > 1) throw new Error(`Heading marks stayed visible at the end of the long note: ${tailMarks}.`)
    await capture(app, page, 'long-1600x900.png')
    console.log('stage 11 e2e ok')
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
