/**
 * Stage 39: two people and one content plan. The owner lets a link change statuses; a colleague keeps the page in
 * their own Karto and marks a post there; the owner's note follows, also when their Karto was closed meanwhile.
 * The share server runs locally under wrangler. SHARE_E2E_SHOTS names a folder for screenshots, CHROME the browser.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron as electron, chromium, type ElectronApplication, type FrameLocator, type Page } from 'playwright'
import { contentPlanBase } from '../../src/domain/content-plan'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const shots = process.env.SHARE_E2E_SHOTS ?? null

const freePort = (): Promise<number> => new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const port = (probe.address() as { port: number }).port
    probe.close(() => resolve(port))
  })
})
const must = (what: string, holds: boolean): void => {
  if (!holds) throw new Error(what)
}
async function until(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 80; tries += 1) {
    if (await holds()) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(what)
}
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(shots, name) })
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'karto-stage39-'))
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const post = (name: string, head: string, text: string): void => write(`owner/work/Content plan/${name}.md`, `---\n${head}\n---\n# ${name}\n\n${text}\n`)
  const note = (name: string): string => readFileSync(join(root, `owner/work/Content plan/${name}.md`), 'utf8')
  const today = new Date().toLocaleDateString('sv-SE')
  write('owner/work/Content plan.base', contentPlanBase('work/Content plan'))
  post('Morning on the island', `status: approved\ndate: ${today}\nformat: video\nplatforms: [ig, tt]\nfilmed: false`, '## Script\n\n1. Sunrise over the water\n2. Coffee on the porch\n\n[Reference](https://example.com/reference)')
  post('Sunset in 20 seconds', `status: draft\ndate: ${today.slice(0, 8)}24\nformat: video\nplatforms: [ig]\nfilmed: true`, 'A quick one.')
  post('What to take on the ferry', `status: draft\ndate: ${today.slice(0, 8)}26\nformat: carousel\nplatforms: [ig]\nfilmed: false`, 'Seven cards.')
  write('reader/Mine.md', 'My own note')

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const worker = spawn(join(repoRoot, 'node_modules', '.bin', 'wrangler'), ['dev', '--config', join(repoRoot, 'cloudflare', 'share.toml'), '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(await freePort()), '--persist-to', join(root, 'state'), '--show-interactive-dev-session=false'], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } })
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0] !== 'ELECTRON_RENDERER_URL' && entry[0] !== 'FLOW_SMOKE'))
  const apps: ElectronApplication[] = []
  const karto = async (who: 'owner' | 'reader', again = false): Promise<Page> => {
    const app = await electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(repoRoot, 'out', 'main', 'index.js')], env: { ...env, FLOW_E2E: '1', FLOW_SETTINGS_DIR: join(root, `${who}-support`), FLOW_E2E_PICK: join(root, who), FLOW_SHARE_SERVER: url }, timeout: 60_000 })
    apps.push(app)
    const page = await app.firstWindow()
    page.on('pageerror', (error) => console.error(`[${who} page error]`, error.message))
    await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
    if (!again) {
      await page.getByTestId('open-folder').click()
      await page.getByTestId('vault-choice-default').click()
      await page.getByTestId('home').waitFor({ timeout: 20_000 })
    }
    return page
  }
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : {})
  try {
    await until('The local Worker starts', () => fetch(url).then(() => true, () => false))
    const owner = await karto('owner')
    for (const name of ['work', 'Content plan']) await owner.locator('.sidebar').getByText(name, { exact: true }).first().click()
    if (await owner.getByTestId('base').count() === 0) await owner.getByText('Content plan', { exact: true }).last().click()
    await owner.getByTestId('share').click()
    await owner.getByTestId('share-create').click()
    const link = await owner.getByTestId('share-link').inputValue()

    const visitor = await (await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 })).newPage()
    await visitor.goto(link)
    await visitor.getByText('Morning on the island').first().click()
    await visitor.getByRole('heading', { name: 'Script' }).waitFor()
    must('A new link is only to read', await visitor.getByTestId('shared-property').count() === 0)
    await owner.getByTestId('share-edit').check()
    await owner.getByTestId('share-popover').getByText('Changes go both ways').waitFor()
    await shot(owner, 'owner-share.png')

    // The colleague keeps the page in their own Karto.
    const reader = await karto('reader')
    await reader.getByTestId('pin-page').click()
    await reader.getByTestId('pin-link').fill('https://karto.my/s/short')
    await reader.getByTestId('pin-submit').click()
    await reader.getByRole('alert').getByText('Copy the whole Karto link').waitFor()
    await reader.getByTestId('pin-link').fill(`Here is the plan ${link}`)
    await shot(reader, 'reader-add.png')
    await reader.getByTestId('pin-submit').click()
    const frame: FrameLocator = reader.frameLocator('.shared-screen iframe')
    await frame.getByTestId('base-board').waitFor({ timeout: 20_000 })
    await reader.locator('[data-testid="shared-screen"][data-state="ready"]').waitFor()
    await shot(reader, 'reader-board.png')
    must('The frame has none of Karto', await reader.frames().find((item) => item.url().startsWith(url))!.evaluate<boolean>('!("flow" in window) || !("shareCreate" in window.flow)'))
    await frame.getByText('Morning on the island').first().click()
    const row = (key: string) => frame.locator(`[data-testid="shared-property"][data-key="${key}"]`)
    await row('status').getByRole('button').click()
    await frame.getByTestId('base-cell-select').selectOption('posted')
    await row('status').getByText('posted').waitFor()
    await row('filmed').getByRole('checkbox').click()
    await shot(reader, 'reader-post.png')
    await apps[1]!.evaluate(({ shell }) => {
      shell.openExternal = async (address) => { (globalThis as { opened?: string }).opened = address }
    })
    await frame.getByText('Reference').click()
    await until('A link in the page opens in the browser', async () => await apps[1]!.evaluate(() => (globalThis as { opened?: string }).opened) === 'https://example.com/reference')
    await row('status').waitFor()
    await until('The status reaches the note', () => note('Morning on the island').includes('status: posted') && note('Morning on the island').includes('filmed: true'))
    must('The rest of the note is as it was', /platforms: \[ ?ig, tt ?\]/.test(note('Morning on the island')) && note('Morning on the island').includes('1. Sunrise over the water'))
    await owner.keyboard.press('Escape')
    await until('The owner sees it on the board', async () => (await owner.locator('[data-testid="base-column"][data-value="posted"]').innerText()).includes('Morning on the island'))
    await shot(owner, 'owner-board.png')

    // A card dragged by the colleague in a browser, while the owner's Karto is closed.
    await apps[0]!.close()
    await visitor.goto('about:blank')
    await visitor.goto(link)
    await visitor.getByTestId('base-board').waitFor()
    const card = visitor.locator('[data-testid="base-row"]', { hasText: 'Sunset in 20 seconds' })
    await card.dragTo(visitor.locator('[data-testid="base-column"][data-value="approved"]'))
    const inApproved = async (page: Page | FrameLocator): Promise<boolean> => (await page.locator('[data-testid="base-column"][data-value="approved"]').innerText()).includes('Sunset in 20 seconds')
    await until('The card moves at once', () => inApproved(visitor))
    await visitor.reload()
    await visitor.getByTestId('base-board').waitFor()
    must('It is there after a reload, with the owner away', await inApproved(visitor))
    must('The note has not changed yet', note('Sunset in 20 seconds').includes('status: draft'))
    const back = await karto('owner', true)
    await until('The change is in the note once the owner is back', () => note('Sunset in 20 seconds').includes('status: approved'))

    // The page is kept between runs, and removed by hand.
    await apps[1]!.close()
    const again = await karto('reader', true)
    await again.getByTestId('pinned-page').click()
    await again.frameLocator('.shared-screen iframe').getByTestId('base-board').waitFor({ timeout: 20_000 })
    await again.getByTestId('pinned-page').hover()
    await again.getByTestId('unpin-page').click()
    await again.getByTestId('unpin-confirm').click()
    await again.getByTestId('pinned-page').waitFor({ state: 'detached' })
    await back.close()
    console.log('STAGE_39_OK')
  } finally {
    await browser.close().catch(() => undefined)
    await Promise.all(apps.map((app) => app.close().catch(() => undefined)))
    worker.kill('SIGTERM')
    rmSync(root, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0), (error: unknown) => {
  console.error(error)
  process.exit(1)
})
