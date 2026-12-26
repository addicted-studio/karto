import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-7')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))
const KEY = 'stage7-routine-key'

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage7-e2e-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  writeVault(vault)

  // A stand-in for the Grok Bot routine webhook: it checks the key and answers 200, as Grok does on accept.
  const received: Array<{ authorization: string | undefined; body: Record<string, unknown> }> = []
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk) => { text += chunk })
    request.on('end', () => {
      received.push({ authorization: request.headers.authorization, body: JSON.parse(text) as Record<string, unknown> })
      response.writeHead(request.headers.authorization === `Bearer ${KEY}` ? 200 : 401)
      response.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const webhook = `http://127.0.0.1:${(server.address() as AddressInfo).port}/routine/webhook`

  let app: ElectronApplication | null = null
  try {
    const opened = await launch(support, vault)
    app = opened.app
    const page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    // A Grok helper is one named bot, with an honest note about what Karto can see.
    await page.getByTestId('nav-agents').click()
    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-name').fill('Scout')
    await page.getByTestId('helper-role').fill('Researcher')
    await page.getByTestId('helper-connection').selectOption('grok')
    await page.getByTestId('helper-connection-note').filter({ hasText: 'the result stays in the bot' }).waitFor()
    await page.getByTestId('helper-submit').click()
    await page.getByText('Name the Grok Bot this agent sends to').waitFor()
    await page.getByTestId('helper-bot-name').fill('Market Scout')
    await page.getByTestId('helper-bot-chat').fill('https://grok.com/chat/market-scout')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-bot').filter({ hasText: 'Market Scout' }).waitFor()

    await page.getByTestId('grok-webhook-url').fill(webhook)
    await page.getByTestId('grok-webhook-key').fill(KEY)
    await page.getByTestId('grok-webhook-save').click()
    await page.getByTestId('grok-webhook-saved').filter({ hasText: '127.0.0.1' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'grok-helper-1280x800.png')

    // Start sends the task once. Karto shows it as handed over, not as finished or live.
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').filter({ hasText: 'Research market opportunities' }).first().click()
    await page.getByTestId('peek-expand').click()
    await page.locator('main [data-testid="task-detail"]').waitFor()
    await page.getByTestId('task-helper').click()
    await page.getByTestId('helper-option').filter({ hasText: 'Scout' }).click()
    await page.getByTestId('start-run').click()
    await page.getByTestId('run-delivered').filter({ hasText: 'Sent to Market Scout' }).waitFor({ timeout: 15_000 })
    if (received.length !== 1) throw new Error(`The webhook got ${received.length} calls.`)
    const call = received[0]!
    if (call.authorization !== `Bearer ${KEY}`) throw new Error('The webhook call did not carry the key.')
    if (call.body.task_id !== '11111111-1111-4111-8111-111111111111' || typeof call.body.run_id !== 'string') {
      throw new Error(`The webhook body did not name the task and run: ${JSON.stringify(call.body)}`)
    }
    if (await page.getByTestId('interrupt-run').count() > 0) throw new Error('A run in Grok offered Stop.')
    await page.getByTestId('open-bot-chat').waitFor()
    const card = page.locator('[data-testid="activity-card"][data-helper="Scout"]')
    await card.filter({ hasText: 'Waiting' }).waitFor()
    await card.filter({ hasText: 'Sent to the bot' }).waitFor()
    await capture(app, page, 'grok-delivered-1280x800.png')

    // The result comes back by hand and lands in Review.
    await page.getByTestId('attach-result-open').click()
    await page.getByTestId('attach-result-text').fill('Three sources: A, B, C.')
    await capture(app, page, 'grok-attach-1280x800.png')
    await page.getByTestId('attach-result-save').click()
    await page.locator('.pill-status').filter({ hasText: 'Review' }).waitFor({ timeout: 15_000 })
    await card.filter({ hasText: 'Idle' }).waitFor({ timeout: 15_000 })
    if (received.length !== 1) throw new Error('Attaching the result sent the task again.')
    console.log('stage 7 e2e ok')
  } finally {
    await app?.close().catch(() => undefined)
    server.closeAllConnections()
    server.close()
  }
}

async function launch(support: string, pick: string): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RUN_AS_NODE
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_SETTINGS_DIR = support
  processEnv.FLOW_E2E_PICK = pick
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, name: string, size = { width: 1280, height: 800 }): Promise<void> {
  await app.evaluate(({ BrowserWindow }, next) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    win.setContentSize(next.width, next.height)
  }, size)
  await page.waitForFunction(
    (next) => {
      const view = globalThis as unknown as { innerWidth: number; innerHeight: number }
      return Math.abs(view.innerWidth - next.width) <= 4 && Math.abs(view.innerHeight - next.height) <= 4
    },
    size,
  )
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  const bytes = Buffer.from(png, 'base64')
  writeFileSync(join(screenshotDir, name), bytes)
  writeFileSync(join(artifactDir, `stage-7-${name}`), bytes)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
