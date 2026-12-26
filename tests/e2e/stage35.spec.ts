/**
 * Stage 35: the pocket's order, links and privacy. A note dropped on a tile lands before it, and one already
 * in the pocket moves there; a link dropped from a browser becomes a note in inbox/ and a tile; "Hide from
 * agents" marks the pocket in .karto/pocket.json and on its tab.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-35')

interface Saved { pockets: Array<{ name: string; agents?: boolean; items: Array<{ path: string }> }> }

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage35-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const outside = join(root, 'outside')
  mkdirSync(join(vault, 'agents'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  writeFileSync(join(vault, 'agents', 'brief.md'), '# Brief for agents\n\nRead this first.\n')
  writeFileSync(join(outside, 'deck.pdf'), '%PDF-1.4\n')
  const saved = (): Saved => JSON.parse(readFileSync(join(vault, '.karto', 'pocket.json'), 'utf8')) as Saved
  const order = (): string => saved().pockets[0]!.items.map((item) => item.path.split('/').pop()).join(',')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault, FLOW_E2E_PICK_POCKET: `${join(outside, 'deck.pdf')}\n${join(vault, 'agents', 'brief.md')}` })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.getByTestId('pocket').waitFor({ timeout: 15_000 })
    await page.getByTestId('pocket-add').click()
    await page.locator('[data-testid="pocket-item"][data-name="brief.md"]').waitFor({ timeout: 15_000 })
    if (order() !== 'deck.pdf,brief.md') throw new Error(`Order after adding: ${order()}`)

    // brief.md, already in the pocket, dropped on the left half of deck.pdf: it moves before it.
    await drop(page, '[data-testid="pocket-item"][data-name="deck.pdf"]', 0.2, { 'application/x-karto-path': 'agents/brief.md' })
    await waitFor(() => order() === 'brief.md,deck.pdf', `Order after the move: ${order()}`)
    // A new note dropped on the right half of brief.md lands between the two.
    await drop(page, '[data-testid="pocket-item"][data-name="brief.md"]', 0.8, { 'application/x-karto-path': 'Hello.md' })
    await waitFor(() => order() === 'brief.md,Hello.md,deck.pdf', `Order after the insert: ${order()}`)
    // Dropped beside the tiles, a file already there stays where it is.
    await drop(page, '[data-testid="pocket-grid"]', 0.98, { 'application/x-karto-path': 'agents/brief.md' }, 0.97)
    await page.waitForTimeout(400)
    if (order() !== 'brief.md,Hello.md,deck.pdf') throw new Error(`Order after a drop beside the tiles: ${order()}`)
    const shown = await page.getByTestId('pocket-item').evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('data-name')).join(','))
    if (shown !== 'brief.md,Hello.md,deck.pdf') throw new Error(`Tiles on screen: ${shown}`)

    // A link from a browser: a note in inbox/ with the link's text as its heading, and a tile for it.
    await drop(page, '[data-testid="pocket-grid"]', 0.98, {
      'text/uri-list': 'https://example.com/guide',
      'text/plain': 'https://example.com/guide',
      'text/html': '<a href="https://example.com/guide">The agent guide</a>',
    }, 0.97)
    await waitFor(() => saved().pockets[0]!.items.length === 4, 'The link did not become a tile.')
    const linkPath = saved().pockets[0]!.items[3]!.path
    if (!/^inbox\/.* The agent guide\.md$/.test(linkPath)) throw new Error(`The link note: ${linkPath}`)
    const linkText = readFileSync(join(vault, linkPath), 'utf8')
    if (!linkText.includes('# The agent guide\n\nhttps://example.com/guide\n')) throw new Error(`The link note says: ${linkText}`)
    await page.locator('[data-testid="pocket-item"]', { hasText: 'The agent guide' }).waitFor({ timeout: 10_000 })
    // Something that is not a web link is refused and writes nothing.
    await drop(page, '[data-testid="pocket-grid"]', 0.98, { 'text/plain': 'file:///etc/hosts' }, 0.97)
    await page.waitForTimeout(400)
    if (saved().pockets[0]!.items.length !== 4 || readdirSync(join(vault, 'inbox')).length !== 1) throw new Error('A file link was kept.')
    await capture(app, page, 'pocket-order-1600x900.png')

    // Hide from agents: the file says so, the tab is marked, and it goes back.
    await page.locator('[data-testid="pocket-tab"][aria-selected="true"]').click({ button: 'right' })
    await page.getByTestId('pocket-agents').click()
    await page.getByTestId('pocket-private').waitFor({ timeout: 10_000 })
    if (saved().pockets[0]!.agents !== false) throw new Error(`pocket.json after hiding: ${JSON.stringify(saved())}`)
    await page.locator('[data-testid="pocket-tab"] .pocket-tab-mark').waitFor({ timeout: 10_000 })
    await capture(app, page, 'pocket-hidden-1600x900.png')
    await page.locator('[data-testid="pocket-tab"][aria-selected="true"]').click({ button: 'right' })
    await page.getByTestId('pocket-agents').click()
    await page.getByTestId('pocket-private').waitFor({ state: 'detached', timeout: 10_000 })
    if (saved().pockets[0]!.agents !== true) throw new Error(`pocket.json after showing: ${JSON.stringify(saved())}`)
    console.log('stage 35 e2e ok')
  } catch (error) {
    if (app && page) await capture(app, page, 'failure-1600x900.png').catch(() => undefined)
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
  }
}

/** A drop as the browser delivers it, at a share of the target's width (and height), carrying these types. */
async function drop(page: Page, selector: string, atX: number, data: Record<string, string>, atY = 0.5): Promise<void> {
  await page.locator(selector).first().evaluate((element, input) => {
    const box = element.getBoundingClientRect()
    // The spec is compiled without the DOM library, so the page's own classes are named through its global.
    const view = globalThis as unknown as { DataTransfer: new () => { setData: (type: string, value: string) => void }; DragEvent: new (type: string, init: object) => never }
    const transfer = new view.DataTransfer()
    for (const [type, value] of Object.entries(input.data)) transfer.setData(type, value)
    const init = { bubbles: true, cancelable: true, clientX: box.left + box.width * input.atX, clientY: box.top + box.height * input.atY, dataTransfer: transfer }
    element.dispatchEvent(new view.DragEvent('dragover', init))
    element.dispatchEvent(new view.DragEvent('drop', init))
  }, { atX, atY, data })
}

async function waitFor(check: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(message)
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
