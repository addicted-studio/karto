import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { FLOW_VERSION } from '../../src/shared/version'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const fakeScript = join(repoRoot, 'tests', 'support', 'fake-app-server.mjs')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-5')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))
const BRIEF = '# Brief\n\nStatus: draft\n'
const size = { width: 1280, height: 800 }

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage5-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const control = join(root, 'control.json')
  writeVault(vault)
  mkdirSync(join(vault, 'diagrams'), { recursive: true })
  writeFileSync(join(vault, 'diagrams', 'map.png'), solidPng(320, 120, [44, 92, 122, 255]))
  writeFileSync(join(vault, 'Notes', 'brief.md'), BRIEF)
  const taskPath = join(vault, 'Tasks', 'research-market.md')
  const taskText = readFileSync(taskPath, 'utf8')
  if (!taskText.includes('![[diagrams/map.png]].')) throw new Error('The fixture sentence no longer ends the image embed with a period.')
  if (!taskText.includes('^market-block')) throw new Error('The fixture lost its block id.')
  writeFileSync(taskPath, taskText.replace('![[diagrams/map.png]].\n', '![[diagrams/map.png]].\n\n![[diagrams/gone.png]]\n'))
  writeControl(control, { loggedIn: true, mode: 'review' })
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch(support, vault, control)
    app = opened.app
    page = opened.page
    await page.getByTestId('vault-none').waitFor()
    await expectText(page, 'Choose a folder')
    await expectText(page, 'Connect an agent, or skip it')
    await capture(app, page, 'onboarding-welcome.png')

    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    // Getting started: a checklist on Home with a progress row in the sidebar; Hide puts it away for good.
    await page.getByTestId('setup').waitFor()
    await page.getByTestId('tour-skip').click()
    await page.getByTestId('setup-progress').waitFor()
    await capture(app, page, 'onboarding-tour.png')
    await page.getByTestId('setup-hide').click()
    await page.getByTestId('setup').waitFor({ state: 'detached' })
    await page.getByTestId('setup-progress').waitFor({ state: 'detached' })

    await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('about')
      if (!item) throw new Error('The About Karto menu item is missing.')
      item.click()
    })
    await page.getByTestId('about-dialog').waitFor()
    const version = (await page.getByTestId('about-version').innerText()).trim()
    if (version !== FLOW_VERSION) throw new Error(`About version was "${version}".`)
    await capture(app, page, 'about.png')
    await page.getByTestId('about-dialog').getByRole('button', { name: 'Close' }).click()
    await page.getByTestId('about-dialog').waitFor({ state: 'detached' })

    await page.getByTestId('nav-agents').click()

    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-name').fill('Ada')
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-screen').waitFor()

    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('task-card').filter({ hasText: 'Research market opportunities' }).click()
    await page.getByTestId('peek-expand').click()
    try {
      await page.getByTestId('task-detail').waitFor({ timeout: 8_000 })
    } catch (error) {
      const text = await page.locator('body').innerText().catch(() => '')
      const ids = await page.evaluate(() => {
        const scope = globalThis as unknown as { document: { querySelectorAll: (selector: string) => Array<{ getAttribute: (name: string) => string | null }> } }
        return Array.from(scope.document.querySelectorAll('[data-testid]')).map((element) => element.getAttribute('data-testid'))
      }).catch(() => [])
      console.error(`Visible test ids: ${ids.join(', ')}`)
      console.error(text.slice(0, 2500))
      throw error
    }
    await page.locator('[data-callout="warning"]').first().waitFor()
    await page.locator('.note-image img').waitFor()
    await page.locator('.note-image-missing').filter({ hasText: 'Image not found' }).waitFor()
    const body = await page.getByTestId('task-body').innerText()
    if (!body.includes('Pricing')) throw new Error('The callout title was not rendered.')
    if (body.includes('[!warning]')) throw new Error('The callout marker is still visible.')
    if (body.includes('^market-block') || body.includes('market-block')) throw new Error('The block id is visible in the live view.')
    const lines = await page.locator('.cm-line').allInnerTexts()
    if (lines.some((line) => line.trim() === '.')) throw new Error('A lone period is rendered as its own line.')
    const saved = readFileSync(taskPath, 'utf8')
    if (!saved.includes('^market-block')) throw new Error('The block id was removed from the file.')
    if (!saved.includes('![[diagrams/map.png]].')) throw new Error('The period after the image embed was removed from the file.')
    await page.locator('[data-callout="warning"]').first().evaluate((element) => {
      const node = element as unknown as { scrollIntoView: (options: { block: string }) => void }
      node.scrollIntoView({ block: 'center' })
    })
    await capture(app, page, 'callouts-images.png')

    await page.getByTestId('task-helper').click()
    await page.getByTestId('helper-option').filter({ hasText: 'Ada' }).click()
    await page.waitForFunction(() => {
      const button = (globalThis as unknown as { document: { querySelector: (selector: string) => { disabled?: boolean } | null } }).document.querySelector('[data-testid="start-run"]')
      return Boolean(button) && button?.disabled !== true
    })
    await page.getByTestId('add-context').click()
    await page.getByTestId('context-search').fill('brief')
    await page.locator('[data-testid="context-option"][data-path="Notes/brief.md"]').click()
    await page.locator('[data-testid="context-chip"][data-path="Notes/brief.md"]').waitFor()
    await page.getByTestId('start-run').click()
    const review = page.getByTestId('review-diff')
    await review.waitFor({ timeout: 20_000 })
    await expectText(page, 'Status: ready')
    const diff = await page.getByTestId('rich-diff').innerText()
    if (diff.includes('---') || diff.includes('+++') || diff.includes('@@')) {
      throw new Error(`The review diff still shows raw headers.\n${diff}`)
    }
    if (!diff.includes('Status: ready') || !diff.includes('Status: draft')) {
      throw new Error(`The review diff is missing the changed lines.\n${diff}`)
    }
    const numbers = await page.locator('.diff-num').allInnerTexts()
    if (!numbers.some((value) => value.trim().length > 0)) throw new Error('The review diff has no line numbers.')
    await page.getByTestId('accept-proposal').evaluate((element) => {
      const node = element as unknown as { scrollIntoView: (options: { block: string }) => void }
      node.scrollIntoView({ block: 'center' })
    })
    await capture(app, page, 'review-diff.png')
    await page.getByTestId('accept-proposal').click()
    await waitForFile(join(vault, 'Notes', 'brief.md'), '# Brief\n\nStatus: ready\n')

    writeControl(control, { loggedIn: true, mode: 'hold' })
    await page.getByTestId('start-run').click()
    await page.getByTestId('activity-status').filter({ hasText: 'Working' }).waitFor({ timeout: 15_000 })
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) throw new Error('No Karto window.')
      win.close()
    })
    await page.getByTestId('close-prompt').waitFor()
    const reason = await page.getByTestId('close-prompt').getAttribute('data-reason')
    if (reason !== 'window') throw new Error(`Close prompt reason was "${reason}".`)
    await expectText(page, 'Close and keep running')
    await expectText(page, 'Quit and stop')
    await capture(app, page, 'close-prompt.png')
    await page.getByTestId('close-cancel').click()
    await page.getByTestId('close-prompt').waitFor({ state: 'detached' })
    await page.getByTestId('interrupt-run').click()
    await page.getByTestId('activity-status').filter({ hasText: /Working|Waiting|Unknown/ }).waitFor({ state: 'detached', timeout: 15_000 })
    console.log('stage 5 e2e ok')
  } catch (error) {
    if (page) {
      try {
        const png = await app?.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          if (!win) return ''
          const image = await win.webContents.capturePage()
          return image.toPNG().toString('base64')
        })
        if (png) writeFileSync('/tmp/flow-stage5-failure.png', Buffer.from(png, 'base64'))
        console.error('Wrote /tmp/flow-stage5-failure.png')
      } catch {
        // The page may already be closed.
      }
    }
    throw error
  } finally {
    await app?.close().catch(() => undefined)
  }
}

// The brief sits in the fixture's Notes folder: a separate notes/ folder would be the same folder on a case-insensitive Mac disk.
const BRIEF_DIFF = '--- a/Notes/brief.md\n+++ b/Notes/brief.md\n@@ -1,3 +1,3 @@\n # Brief\n \n-Status: draft\n+Status: ready\n'

function writeControl(path: string, value: { loggedIn: boolean; mode: string }): void {
  writeFileSync(path, JSON.stringify({ ...value, diff: BRIEF_DIFF }))
}

async function waitForFile(path: string, expected: string): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < 8_000) {
    if (readFileSync(path, 'utf8') === expected) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`The note was not updated. It is: ${readFileSync(path, 'utf8')}`)
}

async function launch(support: string, pick: string, control: string): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RUN_AS_NODE
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_E2E_TOUR = '1'
  processEnv.FLOW_SETTINGS_DIR = support
  processEnv.FLOW_E2E_PICK = pick
  processEnv.FLOW_CODEX_COMMAND = process.execPath
  processEnv.FLOW_CODEX_ARGS = JSON.stringify([fakeScript])
  processEnv.FAKE_CONTROL = control
  const app = await electron.launch({ executablePath: electronPath, args: [mainPath], env: processEnv, timeout: 60_000 })
  app.process().stdout?.on('data', (chunk) => process.stdout.write(chunk))
  app.process().stderr?.on('data', (chunk) => process.stderr.write(chunk))
  const page = await app.firstWindow()
  page.on('console', (message) => {
    console.log(`PAGE ${message.type()}: ${message.text()}`)
  })
  page.on('pageerror', (error) => {
    console.error(`PAGEERROR ${error.stack ?? error.message}`)
  })
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  return { app, page }
}

async function capture(app: ElectronApplication, page: Page, name: string): Promise<void> {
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
  writeFileSync(join(artifactDir, `stage-5-${name}`), bytes)
}

async function expectText(page: Page, text: string): Promise<void> {
  const body = await page.locator('body').innerText()
  if (!body.includes(text)) throw new Error(`Missing text: ${text}`)
}

function solidPng(width: number, height: number, color: [number, number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1)
    raw[row] = 0
    for (let x = 0; x < width; x += 1) {
      const index = row + 1 + x * 4
      raw[index] = color[0]
      raw[index + 1] = color[1]
      raw[index + 2] = color[2]
      raw[index + 3] = color[3]
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', Buffer.from([
      (width >>> 24) & 255, (width >>> 16) & 255, (width >>> 8) & 255, width & 255,
      (height >>> 24) & 255, (height >>> 16) & 255, (height >>> 8) & 255, height & 255,
      8, 6, 0, 0, 0,
    ])),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(8 + body.length)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body) >>> 0, 4 + body.length)
  return out
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
