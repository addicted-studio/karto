import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { sha256 } from '../../src/domain/revision'
import { writeLocalSettings } from '../../src/storage/settings'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-1')

const sizes = [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
] as const

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-e2e-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  const missing = join(root, 'moved-away')
  const denied = join(root, 'private')
  writeVault(vault)
  mkdirSync(denied)
  chmodSync(denied, 0o000)
  const before = snapshot(vault)
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    await expectText(page, 'Open a folder')
    await expectText(page, 'Nothing is uploaded')
    await expectLogo(page)
    for (const size of sizes) {
      await capture(app, page, size, `empty-${size.width}x${size.height}.png`)
    }

    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice').waitFor()
    await expectText(page, 'Use this folder as is')
    await expectText(page, 'Using this folder as it is is the default')
    await expectText(page, vault)
    if (readdirSync(vault).includes('Karto')) throw new Error('Karto was created before the folder was confirmed.')
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Notes"]').waitFor()
    await page.locator('[data-entry="Tasks"]').waitFor()
    await page.getByRole('button', { name: 'Expand Notes' }).click()
    await page.locator('[data-entry="plain.md"]').waitFor()
    await page.locator('[data-entry="заметка.md"]').waitFor()
    await page.getByRole('button', { name: 'Expand Tasks' }).click()
    await page.locator('[data-entry="research-market.md"]').waitFor()
    const plainLabel = await page.locator('[data-entry="plain.md"] .tree-label').innerText()
    if (plainLabel !== 'plain') throw new Error(`The tree showed "${plainLabel}" instead of the note title.`)
    const researchLabel = await page.locator('[data-entry="research-market.md"] .tree-label').innerText()
    if (researchLabel !== 'research-market') throw new Error(`The tree showed "${researchLabel}" instead of the note title.`)
    const labels = await page.locator('.sidebar .tree-label').allInnerTexts()
    for (const label of labels) {
      if (label.toLowerCase().endsWith('.md')) throw new Error(`The sidebar still shows a Markdown extension: ${label}`)
    }
    await page.getByTestId('nav-all-tasks').click()
    await page.getByText('Research market opportunities').waitFor({ timeout: 15_000 })
    await expectText(page, 'CRLF task')
    // "This Mac" lists the real agent sessions on the machine, by name; the sample-data check is about the rest.
    const machineText = await page.getByTestId('machine').innerText().catch(() => '')
    const boardText = (await page.locator('body').innerText()).replace(machineText, '')
    for (const banned of ['Markets', 'Agent Desk', 'Claude', 'Codex', 'Grok', 'Invite', "Someone's workspace"]) {
      if (boardText.includes(banned)) throw new Error(`The shell shows sample data: ${banned}`)
    }
    for (const size of sizes) {
      await capture(app, page, size, `vault-${size.width}x${size.height}.png`)
    }

    await page.locator('[data-entry="plain.md"]').click()
    await page.getByTestId('note-text').waitFor()
    const note = await page.getByTestId('note-text').innerText()
    if (!note.includes('A plain note.')) throw new Error('The note preview is not the file on disk.')
    if (!note.includes('No Karto metadata belongs here.')) throw new Error('The note preview dropped part of the file.')
    const title = await page.getByTestId('note-title').inputValue()
    if (title !== 'plain') throw new Error(`The note title was "${title}".`)
    for (const size of sizes) {
      await capture(app, page, size, `note-${size.width}x${size.height}.png`)
    }

    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('new-task').click()
    await page.getByTestId('create-task-dialog').waitFor()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await page.getByTestId('create-task-dialog').waitFor({ state: 'hidden' })
    if (snapshot(vault) !== before) throw new Error('Browsing the vault changed a file.')
    if (readdirSync(vault).includes('.karto')) throw new Error('Browsing created .karto in the vault.')

    await app.close()
    app = null
    page = null

    const reopened = await launch({ FLOW_SETTINGS_DIR: support })
    app = reopened.app
    page = reopened.page
    await page.locator('[data-entry="Notes"]').waitFor({ timeout: 15_000 })
    await expectText(page, 'Home')
    if (snapshot(vault) !== before) throw new Error('Reopening the vault changed a file.')
    await app.close()
    app = null
    page = null

    writeLocalSettings(support, { schema: 1, vaultPath: missing, onboardingDone: true, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 })
    const missingApp = await launch({ FLOW_SETTINGS_DIR: support })
    app = missingApp.app
    page = missingApp.page
    await page.getByTestId('vault-missing').waitFor()
    await expectText(page, 'moved or deleted')
    await expectText(page, 'Choose another folder')
    for (const size of sizes) {
      await capture(app, page, size, `missing-${size.width}x${size.height}.png`)
    }
    await app.close()
    app = null
    page = null

    writeLocalSettings(support, { schema: 1, vaultPath: denied, onboardingDone: true, theme: 'system', morningReminder: true, afternoonReminder: false, keepFree: 10 })
    const deniedApp = await launch({ FLOW_SETTINGS_DIR: support })
    app = deniedApp.app
    page = deniedApp.page
    await page.getByTestId('vault-denied').waitFor()
    await expectText(page, 'No access to this folder')
    await expectText(page, 'permission')
    for (const size of sizes) {
      await capture(app, page, size, `denied-${size.width}x${size.height}.png`)
    }
    await app.close()
    app = null
    page = null

    if (snapshot(vault) !== before) throw new Error('The vault changed by the end of the UI run.')

    const parent = join(root, 'Documents')
    mkdirSync(parent)
    const creating = await launch({ FLOW_SETTINGS_DIR: join(root, 'support-create'), FLOW_E2E_PICK: parent })
    app = creating.app
    page = creating.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice').waitFor()
    await expectText(page, `Karto will create ${join(parent, 'Karto')}`)
    if (readdirSync(parent).length !== 0) throw new Error('The Karto folder was created before confirmation.')
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('vault-path-note').waitFor()
    await expectText(page, 'Karto created this folder')
    if (readdirSync(parent).join() !== 'Karto') throw new Error(`Expected only a Karto folder, found ${readdirSync(parent).join()}`)
    if (readdirSync(join(parent, 'Karto')).length !== 0) throw new Error('The new Karto folder was not empty.')
    await app.close()
    app = null
    page = null

    const named = join(root, 'flow')
    mkdirSync(named)
    writeFileSync(join(named, 'Hello.md'), 'Hello\n')
    const namedApp = await launch({ FLOW_SETTINGS_DIR: join(root, 'support-named'), FLOW_E2E_PICK: named })
    app = namedApp.app
    page = namedApp.page
    await page.getByTestId('open-folder').click()
    await page.locator('[data-entry="Hello.md"] .tree-label').waitFor()
    const hello = await page.locator('[data-entry="Hello.md"] .tree-label').innerText()
    if (hello !== 'Hello') throw new Error(`Expected the title Hello, got ${hello}`)
    if (readdirSync(named).some((name) => name.toLowerCase() === 'flow')) throw new Error('A Karto folder was nested inside a folder named flow.')
    await app.close()
    app = null
    page = null

    console.log('e2e ok')
  } catch (error) {
    if (page) {
      try {
        await page.screenshot({ path: '/tmp/flow-e2e-failure.png' })
        console.error('Wrote /tmp/flow-e2e-failure.png')
      } catch {
        // The page may already be closed.
      }
    }
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    chmodSync(denied, 0o755)
    rmSync(root, { recursive: true, force: true })
  }
}

async function launch(env: { FLOW_SETTINGS_DIR: string; FLOW_E2E_PICK?: string }): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RENDERER_URL
  delete processEnv.FLOW_SMOKE
  processEnv.FLOW_E2E = '1'
  processEnv.FLOW_SETTINGS_DIR = env.FLOW_SETTINGS_DIR
  if (env.FLOW_E2E_PICK) processEnv.FLOW_E2E_PICK = env.FLOW_E2E_PICK
  else delete processEnv.FLOW_E2E_PICK
  const app = await electron.launch({
    executablePath: electronPath,
    args: [mainPath],
    env: processEnv,
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-ready="true"]', { timeout: 30_000 })
  await page.evaluate(() => {
    const scope = globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }
    return scope.document.fonts.ready
  })
  return { app, page }
}

async function capture(
  app: ElectronApplication,
  page: Page,
  size: { width: number; height: number },
  name: string,
): Promise<void> {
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
  await assertLayout(page, size.width, size.height)
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) throw new Error('No Karto window.')
    const image = await win.webContents.capturePage()
    return image.toPNG().toString('base64')
  })
  writeFileSync(join(screenshotDir, name), Buffer.from(png, 'base64'))
}

async function assertLayout(page: Page, width: number, height: number): Promise<void> {
  const boxes = await page.evaluate(() => {
    const scope = globalThis as unknown as {
      document: {
        querySelector: (selector: string) => { getBoundingClientRect: () => { x: number; y: number; right: number; bottom: number; width: number; height: number } } | null
      }
    }
    return ['sidebar', 'main', 'activity'].map((id) => {
      const element = scope.document.querySelector(`[data-region="${id}"]`)
      if (!element) throw new Error(`Missing region ${id}`)
      const rect = element.getBoundingClientRect()
      return { id, x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
    })
  })
  const byId = new Map(boxes.map((box) => [box.id, box]))
  const sidebar = byId.get('sidebar')
  const mainRegion = byId.get('main')
  const activity = byId.get('activity')
  if (!sidebar || !mainRegion || !activity) throw new Error(`Missing region box ${JSON.stringify(boxes)}`)
  if (sidebar.right > mainRegion.x + 1) throw new Error(`Sidebar overlaps main ${JSON.stringify(boxes)}`)
  if (mainRegion.right > activity.x + 1) throw new Error(`Main overlaps activity ${JSON.stringify(boxes)}`)
  if (sidebar.x < -1 || activity.right > width + 4) throw new Error(`Regions leave the ${width}x${height} viewport ${JSON.stringify(boxes)}`)
  if (sidebar.height < height - 4 || mainRegion.height < height - 4 || activity.height < height - 4) {
    throw new Error(`Regions do not fill ${width}x${height} ${JSON.stringify(boxes)}`)
  }
  if (sidebar.width < 200 || activity.width < 240 || mainRegion.width < 480) {
    throw new Error(`A region collapsed at ${width}x${height} ${JSON.stringify(boxes)}`)
  }
}

async function expectText(page: Page, text: string): Promise<void> {
  const body = await page.locator('body').innerText()
  if (!body.includes(text)) throw new Error(`Missing text: ${text}`)
}

async function expectLogo(page: Page): Promise<void> {
  const box = await page.locator('img[alt="flow"]').boundingBox()
  if (!box || box.width < 40 || box.height < 16) throw new Error(`Wordmark is not visible: ${JSON.stringify(box)}`)
}

function snapshot(root: string): string {
  const lines: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const stat = lstatSync(absolute, { bigint: true })
      const rel = relative(root, absolute)
      if (stat.isSymbolicLink()) {
        lines.push(`link:${rel}:${stat.mtimeNs.toString()}`)
        continue
      }
      if (stat.isDirectory()) {
        lines.push(`dir:${rel}:${stat.mtimeNs.toString()}:${stat.mode.toString()}`)
        walk(absolute)
        continue
      }
      const bytes = readFileSync(absolute)
      lines.push(`file:${rel}:${stat.mtimeNs.toString()}:${stat.size.toString()}:${stat.mode.toString()}:${sha256(bytes)}`)
    }
  }
  walk(root)
  lines.sort()
  return lines.join('\n')
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
