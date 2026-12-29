/**
 * Stage 38: a page shared by a link. A content plan is shared from its own screen; the link opens in a browser with
 * the board, the calendar and the scripts, read only; an edit reaches the open page; a page outside the plan is not
 * there; Stop sharing turns the link off. The share server runs locally under wrangler, with no account.
 * SHARE_E2E_SHOTS names a folder for screenshots, CHROME the browser when Playwright has none of its own.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { _electron as electron, chromium, type Page } from 'playwright'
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
async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return
  mkdirSync(shots, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(shots, name) })
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'karto-stage38-'))
  const vault = join(root, 'vault')
  const write = (path: string, text: string | Buffer): void => {
    mkdirSync(dirname(join(vault, path)), { recursive: true })
    writeFileSync(join(vault, path), text)
  }
  const post = (name: string, head: string, text: string): void => write(`work/Content plan/${name}.md`, `---\n${head}\n---\n# ${name}\n\n${text}\n`)
  const today = new Date().toLocaleDateString('sv-SE')
  const month = today.slice(0, 8)
  if (process.env.SHARE_E2E_PICTURE) write('attachments/island.png', readFileSync(process.env.SHARE_E2E_PICTURE))
  write('work/Content plan.base', contentPlanBase('work/Content plan'))
  post('Morning on the island', `status: planned\ndate: ${today}\nformat: video\nplatforms: [ig, tt]`, `%%A note to myself%%
## Script

1. **Shot 1.** Sunrise, the camera goes from the water to the house
2. **Shot 2.** Coffee on the porch, no words

![[island.png]]

- [x] Check the time of sunrise
- [ ] Charge the drone

Next: [[work/Content plan/Sunset in 20 seconds]]. Paid from [[work/Money/Budget]].`)
  post('Sunset in 20 seconds', `status: posted\ndate: ${month}24\nformat: video\nplatforms: [ig, tt, rn]`, 'A quick one.')
  post('What to take on the ferry', `status: approved\ndate: ${month}26\nformat: carousel\nplatforms: [ig]`, 'Seven cards.')
  post('Three cafes with sockets', `status: draft\ndate: ${month}30\nformat: carousel\nplatforms: [ig, rn]`, 'Draft.')
  post('Why I never set an alarm', 'status: idea\nformat: video\nplatforms: [tt]', 'Idea.')
  post('Moving with one bag', 'status: idea\nformat: text\nplatforms: [th]', 'Idea.')
  write('work/Money/Budget.md', 'Private figures')

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const worker = spawn(join(repoRoot, 'node_modules', '.bin', 'wrangler'), ['dev', '--config', join(repoRoot, 'cloudflare', 'share.toml'), '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(await freePort()), '--persist-to', join(root, 'state'), '--show-interactive-dev-session=false'], { stdio: 'ignore', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } })
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0] !== 'ELECTRON_RENDERER_URL' && entry[0] !== 'FLOW_SMOKE'))
  const app = await electron.launch({ executablePath: electronPath, args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), join(repoRoot, 'out', 'main', 'index.js')], env: { ...env, FLOW_E2E: '1', FLOW_SETTINGS_DIR: join(root, 'support'), FLOW_E2E_PICK: vault, FLOW_SHARE_SERVER: url }, timeout: 60_000 })
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ['--no-sandbox'] } : {})
  try {
    for (let tries = 0; tries < 160; tries += 1) {
      if (await fetch(url).then(() => true, () => false)) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const page = await app.firstWindow()
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })
    await page.keyboard.press('Meta+k').catch(() => undefined)
    await openPlan(page)
    await page.getByTestId('share').click()
    await page.getByTestId('share-popover').getByText('6 pages').waitFor()
    await shot(page, 'app-before.png')
    await page.getByTestId('share-create').click()
    await page.getByTestId('share-link').waitFor({ timeout: 20_000 })
    await shot(page, 'app-shared.png')
    const link = await page.getByTestId('share-link').inputValue()

    const context = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 })
    const reader = await context.newPage()
    const problems: string[] = []
    reader.on('pageerror', (error) => problems.push(error.message))
    reader.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text()) })
    await reader.goto(link)
    await reader.getByTestId('base-board').waitFor()
    must('Nothing can be changed there', await reader.locator('[data-testid="base-new"], .base-tools, [data-testid="share"]').count() === 0)
    await shot(reader, 'browser-board.png')
    await reader.getByRole('tab', { name: 'Calendar' }).click()
    await reader.getByTestId('base-calendar').waitFor()
    await shot(reader, 'browser-calendar.png')
    await reader.getByText('Morning on the island').first().click()
    await reader.getByRole('heading', { name: 'Script' }).waitFor()
    const text = await reader.locator('main').innerText()
    must('The comment stays on the Mac', !text.includes('note to myself'))
    must('A link out of the plan is only its word', text.includes('Paid from Budget') && await reader.locator('.note-wiki').count() === 1)
    await shot(reader, 'browser-page.png')
    await reader.locator('.note-wiki').click()
    await reader.getByText('A quick one.').waitFor()
    await reader.goBack()
    await reader.getByRole('heading', { name: 'Script' }).waitFor()

    const phone = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true })).newPage()
    await phone.goto(link)
    await phone.getByTestId('base-board').waitFor()
    await shot(phone, 'phone-board.png')
    await phone.getByRole('tab', { name: 'Calendar' }).click()
    await shot(phone, 'phone-calendar.png')
    await phone.getByText('Morning on the island').first().click()
    await phone.getByRole('heading', { name: 'Script' }).waitFor()
    await shot(phone, 'phone-page.png')
    must('A phone has no sideways scroll', await phone.evaluate<boolean>('document.documentElement.scrollWidth <= window.innerWidth'))

    // An edit made outside the window reaches the server by itself, and the reader when they come back to the page.
    write('work/Content plan/Sunset in 20 seconds.md', '---\nstatus: posted\n---\nThe text is new now.')
    let seen = false
    for (let tries = 0; tries < 60 && !seen; tries += 1) {
      await reader.waitForTimeout(500)
      await reader.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
      await reader.locator('.note-wiki').click()
      await reader.waitForTimeout(100)
      seen = (await reader.locator('main').innerText()).includes('The text is new now.')
      await reader.goBack()
      await reader.getByRole('heading', { name: 'Script' }).waitFor()
    }
    must('An edit reaches the open link', seen)

    await page.getByTestId('share-stop').click()
    await page.getByTestId('share-create').waitFor({ timeout: 20_000 })
    await reader.reload()
    await reader.getByText('This link does not work').waitFor()
    await shot(reader, 'browser-off.png')
    // The server says 404 for a link that is off, and the browser writes that down.
    must(`The reader's page has no errors: ${problems.join(' | ')}`, problems.filter((item) => !item.includes('404')).length === 0)

    // A page deleted from the folder leaves its link in Settings, and it is turned off there.
    await page.getByTestId('share-create').click()
    const second = await page.getByTestId('share-link').inputValue()
    must('A new link has a new address', second !== link)
    rmSync(join(vault, 'work', 'Content plan.base'))
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('shared-links').scrollIntoViewIfNeeded()
    await shot(page, 'app-settings.png')
    await page.getByTestId('shared-link-stop').click()
    await page.getByTestId('shared-links').waitFor({ state: 'detached', timeout: 20_000 })
    must('The second link is off too', (await fetch(second.replace('/s/', '/s/data/').split('#')[0]!)).status === 404)
    console.log('STAGE_38_OK')
  } finally {
    await browser.close().catch(() => undefined)
    await app.close().catch(() => undefined)
    worker.kill('SIGTERM')
    rmSync(root, { recursive: true, force: true })
  }
}

async function openPlan(page: Page): Promise<void> {
  await page.keyboard.press('Escape')
  for (const name of ['work', 'Content plan']) await page.locator('.sidebar, [data-testid="sidebar"]').getByText(name, { exact: true }).first().click()
  if (await page.getByTestId('base').count() === 0) await page.getByText('Content plan', { exact: true }).last().click()
  await page.getByTestId('base').waitFor({ timeout: 10_000 })
}

main().then(() => process.exit(0), (error: unknown) => {
  console.error(error)
  process.exit(1)
})
