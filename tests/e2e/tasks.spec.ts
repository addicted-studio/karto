import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { sha256 } from '../../src/domain/revision'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-2')
const stage3Dir = join(repoRoot, 'docs', 'screenshots', 'stage-3')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))

const sizes = [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
] as const

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-tasks-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault)
  writeFileSync(join(vault, 'Hello.md'), 'Hello\n')
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice').waitFor()
    await page.getByTestId('vault-choice-default').click()
    await page.locator('[data-entry="Hello.md"]').waitFor()
    for (const size of sizes) await capture(app, page, size, `home-${size.width}x${size.height}.png`)
    publishStage3('home-1600x900.png', 'after-home-1600x900.png')

    await page.getByTestId('new-project').click()
    await page.getByTestId('new-project-dialog').waitFor()
    await page.getByTestId('project-name').fill('Field notes')
    await page.getByTestId('create-project-submit').click()
    await page.getByTestId('project-title').waitFor()
    if ((await page.getByTestId('project-title').inputValue()) !== 'Field notes') throw new Error('The project board did not open.')
    await page.getByTestId('new-task').click()
    await page.getByTestId('create-task-dialog').waitFor()
    await page.getByTestId('task-title').fill('Write the brief')
    await page.getByTestId('create-task-submit').click()
    // A new task opens in the side panel; the board stays behind it.
    await page.getByTestId('task-peek').waitFor()
    await page.getByTestId('peek-close').click()
    await page.locator('[data-testid="column-backlog"]').getByText('Write the brief').waitFor()

    const taskFiles = readdirSync(join(vault, 'Tasks')).filter((name) => name.endsWith('.md'))
    if (taskFiles.length !== 1) throw new Error(`Expected one task file, found ${taskFiles.join(', ')}`)
    const taskPath = join(vault, 'Tasks', taskFiles[0] ?? '')
    const created = readFileSync(taskPath, 'utf8')
    if (!created.includes('inbox: false')) throw new Error('A task created on the board was left unsorted.')
    if (!created.includes('project_id:')) throw new Error('The task was not linked to the project.')

    await page.getByTestId('nav-all-tasks').click()
    await page.locator('[data-testid="column-backlog"]').getByText('Write the brief').waitFor()
    await page.getByTestId('nav-work').click()
    await page.locator('[data-testid="column-backlog"]').getByText('Write the brief').waitFor()
    await page.getByTestId('nav-project').click()
    const card = page.getByTestId('task-card').filter({ hasText: 'Write the brief' })
    await card.focus()
    await card.press('ArrowRight')
    await page.locator('[data-testid="column-in_progress"]').getByText('Write the brief').waitFor()
    await page.getByTestId('nav-all-tasks').click()
    await page.locator('[data-testid="column-in_progress"]').getByText('Write the brief').waitFor()
    const moved = readFileSync(taskPath, 'utf8')
    if (!moved.includes('status: in_progress')) throw new Error('The status change was not written to the task file.')
    for (const size of sizes) await capture(app, page, size, `board-${size.width}x${size.height}.png`)
    publishStage3('board-1600x900.png', 'after-board-1600x900.png')

    await page.getByTestId('layout-list').click()
    await page.getByTestId('list').getByText('Write the brief').waitFor()
    await capture(app, page, sizes[0], 'list-1280x800.png')
    await capture(app, page, sizes[1], 'list-1600x900.png')
    publishStage3('list-1600x900.png', 'after-list-1600x900.png')
    await page.getByTestId('layout-board').click()
    await page.locator('[data-testid="column-in_progress"]').waitFor()
    await openFilters(page)
    await page.getByTestId('filter-sort').click()
    await page.getByRole('menuitemradio', { name: 'Priority' }).click()
    await page.getByTestId('filter-sort').filter({ hasText: 'Priority' }).waitFor()
    await openFilters(page)
    await page.getByTestId('filter-project').click()
    await page.getByRole('menuitemradio', { name: 'Field notes' }).click()
    await page.getByTestId('filter-project').filter({ hasText: 'Field notes' }).waitFor()
    await page.getByTestId('save-board').click()
    await page.getByTestId('name-input').fill('This week')
    await page.getByTestId('name-submit').click()
    await page.getByTestId('nav-custom-board').filter({ hasText: 'This week' }).waitFor()
    await openFilters(page)
    const body = await page.locator('body').innerText()
    if (!body.includes('Sort: Priority')) throw new Error('The sort control did not show Priority.')
    if (!body.includes('Project: Field notes')) throw new Error('The project filter did not show Field notes.')
    await page.keyboard.press('Escape')

    await app.close()
    app = null
    page = null
    const reopened = await launch({ FLOW_SETTINGS_DIR: support })
    app = reopened.app
    page = reopened.page
    await page.locator('[data-entry="Hello.md"]').waitFor({ timeout: 15_000 })
    await page.getByTestId('nav-all-tasks').click()
    await page.locator('[data-testid="column-in_progress"]').getByText('Write the brief').waitFor()
    await openFilters(page)
    const persisted = await page.locator('body').innerText()
    if (!persisted.includes('Sort: Priority')) throw new Error('Sort did not survive restart.')
    if (!persisted.includes('Project: Field notes')) throw new Error('The project filter did not survive restart.')
    await page.keyboard.press('Escape')
    await page.getByTestId('nav-custom-board').filter({ hasText: 'This week' }).waitFor()
    if (!readFileSync(taskPath, 'utf8').includes('Write the brief')) throw new Error('The task file did not survive restart.')

    await page.getByTestId('task-card').filter({ hasText: 'Write the brief' }).click()
    await page.getByTestId('task-detail').waitFor()
    const beforeConflict = readFileSync(taskPath, 'utf8')
    writeFileSync(taskPath, beforeConflict.replaceAll('Write the brief', 'External edit'))
    await page.getByTestId('task-title').fill('Local edit')
    await page.getByTestId('task-conflict').waitFor({ timeout: 15_000 })
    const conflictText = await page.getByTestId('task-conflict').innerText()
    if (!conflictText.includes('Local edit')) throw new Error(`The local edit is not shown: ${conflictText}`)
    if (!conflictText.includes('External edit')) throw new Error(`The disk version is not shown: ${conflictText}`)
    const disk = readFileSync(taskPath, 'utf8')
    if (disk.includes('Local edit')) throw new Error('Karto wrote the local edit over the external change.')
    if (!disk.includes('External edit')) throw new Error('The external edit is no longer on disk.')
    await page.getByTestId('keep-disk').click()
    await page.getByTestId('task-conflict').waitFor({ state: 'hidden' })
    await page.locator('[data-region="main"]').evaluate((element) => {
      element.scrollTop = 0
    })
    await capture(app, page, sizes[0], 'task-1280x800.png')

    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-inbox').click()
    await page.getByTestId('inbox-new-task').click()
    await page.getByTestId('task-title').fill('Sort me later')
    await page.getByTestId('create-task-submit').click()
    await page.getByTestId('inbox-task').filter({ hasText: 'Sort me later' }).waitFor()
    const inboxText = await page.getByTestId('inbox').innerText()
    if (inboxText.includes('External edit') || inboxText.includes('Write the brief')) {
      throw new Error('A task created on the board is waiting in Inbox.')
    }
    const inboxFile = readdirSync(join(vault, 'Tasks')).map((name) => readFileSync(join(vault, 'Tasks', name), 'utf8')).find((text) => text.includes('Sort me later'))
    if (!inboxFile?.includes('inbox: true')) throw new Error('The inbox task was stored as already sorted.')
    await capture(app, page, sizes[0], 'inbox-1280x800.png')
    await page.getByTestId('mark-sorted').click()
    await page.getByText('Nothing is waiting to be sorted').waitFor()

    await page.getByTestId('nav-project').click()
    await page.getByTestId('delete-project').click()
    await page.getByTestId('delete-project-dialog').waitFor()
    const deleteText = await page.getByTestId('delete-project-dialog').innerText()
    if (!deleteText.includes('1 task uses this project')) throw new Error(`Delete did not ask where the task should go: ${deleteText}`)
    await page.getByTestId('delete-project-choice').selectOption('unlink')
    await page.getByTestId('delete-project-confirm').click()
    await page.locator('[data-testid="nav-project"]').first().waitFor({ state: 'detached', timeout: 10_000 })
    if (!readFileSync(taskPath, 'utf8').includes('External edit')) throw new Error('Deleting the project removed the task file.')

    await app.close()
    app = null
    page = null

    const fixtureRoot = join(root, 'fixture')
    const fixtureSupport = join(root, 'fixture-support')
    writeVault(fixtureRoot)
    const beforeFixture = readFileSync(join(fixtureRoot, 'Tasks', 'research-market.md'))
    const duplicateBefore = sha256(readFileSync(join(fixtureRoot, 'Tasks', 'duplicate-a.md'))) + sha256(readFileSync(join(fixtureRoot, 'Tasks', 'duplicate-b.md')))
    const invalidBefore = sha256(readFileSync(join(fixtureRoot, 'Tasks', 'invalid-yaml.md')))
    const fixtureApp = await launch({ FLOW_SETTINGS_DIR: fixtureSupport, FLOW_E2E_PICK: fixtureRoot })
    app = fixtureApp.app
    page = fixtureApp.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('nav-all-tasks').click()
    await page.getByText('uses the same task').first().waitFor({ timeout: 15_000 })
    await page.getByText('invalid-yaml.md').waitFor()
    if (readdirSync(fixtureRoot).includes('.karto')) throw new Error('Reading tasks created .flow.')
    const research = page.locator('[data-testid="column-backlog"]').getByTestId('task-card').filter({ hasText: 'Research market opportunities' })
    await research.focus()
    await research.press('ArrowRight')
    await page.locator('[data-testid="column-in_progress"]').getByText('Research market opportunities').waitFor()
    const afterResearch = readFileSync(join(fixtureRoot, 'Tasks', 'research-market.md'), 'utf8')
    for (const kept of ['custom_field: "keep me"', 'status comment', '[[Projects/Agent Desk|the desk]]', 'status: in_progress']) {
      if (!afterResearch.includes(kept)) throw new Error(`Status change dropped "${kept}".`)
    }
    if (sha256(readFileSync(join(fixtureRoot, 'Tasks', 'duplicate-a.md'))) + sha256(readFileSync(join(fixtureRoot, 'Tasks', 'duplicate-b.md'))) !== duplicateBefore) {
      throw new Error('Duplicate task files were rewritten.')
    }
    if (sha256(readFileSync(join(fixtureRoot, 'Tasks', 'invalid-yaml.md'))) !== invalidBefore) {
      throw new Error('Invalid YAML was rewritten.')
    }
    if (beforeFixture.equals(readFileSync(join(fixtureRoot, 'Tasks', 'research-market.md')))) {
      throw new Error('The status change did not reach the research note.')
    }
    await capture(app, page, sizes[0], 'problems-1280x800.png')

    console.log('tasks e2e ok')
  } catch (error) {
    if (page) {
      try {
        await page.screenshot({ path: '/tmp/flow-tasks-failure.png' })
        console.error('Wrote /tmp/flow-tasks-failure.png')
      } catch {
        // The page may already be closed.
      }
    }
    throw error
  } finally {
    if (app) await app.close().catch(() => undefined)
    rmSync(root, { recursive: true, force: true })
    for (const name of ['board-1280x800.png', 'board-1600x900.png', 'list-1280x800.png', 'task-1280x800.png', 'inbox-1280x800.png', 'home-1280x800.png']) {
      const source = join(screenshotDir, name)
      try {
        writeFileSync(join(artifactDir, name), readFileSync(source))
      } catch {
        // A failed run may not have produced every screenshot.
      }
    }
  }
}

async function openFilters(page: Page): Promise<void> {
  if (await page.getByTestId('filters-popover').count()) return
  await page.getByTestId('filters-button').click()
  await page.getByTestId('filters-popover').waitFor()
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

function publishStage3(from: string, to: string): void {
  mkdirSync(stage3Dir, { recursive: true })
  copyFileSync(join(screenshotDir, from), join(stage3Dir, to))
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
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
