/**
 * Stage 14: the task trail. A task page shows where work on it happened; the user adds a link, it lands under
 * `## Trail` in the task file and shows in the list; a session line Karto wrote earlier shows a Resume button.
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
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-14')

function task(id: string, title: string, body: string): string {
  return [
    '---', 'flow:', '  schema: 1', '  kind: task', `  id: "${id}"`, `  title: "${title}"`, '  area: work', '  project_id: null',
    '  status: backlog', '  assignee_id: null', '  priority: p2', '  important: false', '  due_date: null', '  inbox: false',
    '  created_at: "2026-11-01T00:00:00Z"', '  updated_at: "2026-11-01T00:00:00Z"', '  completed_at: null', '---', body, '',
  ].join('\n')
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage14-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Tasks'), { recursive: true })
  const withTrail = 'Ship it.\n\n## Trail\n\n- 2026-11-03 17:30 · Claude Code (Chronicler) · session 3f2a in ~/Karto · 4 calls on this task · resume: `claude --resume 3f2a`'
  writeFileSync(join(vault, 'Tasks', 'alpha.md'), task('t-alpha', 'Alpha', withTrail))
  writeFileSync(join(vault, 'Tasks', 'beta.md'), task('t-beta', 'Beta', 'Plain body.'))
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('nav-all-tasks').waitFor()
    await page.getByTestId('nav-all-tasks').click()

    // A session line Karto wrote shows with its Resume button.
    await page.locator('[data-task-id="t-alpha"]').click()
    const peek = page.getByTestId('task-peek')
    await peek.waitFor()
    await peek.locator('[data-testid="trail-entry"][data-kind="trail"]').waitFor()
    const first = await peek.locator('[data-testid="trail-entry"][data-kind="trail"]').first().innerText()
    if (!first.includes('Claude Code (Chronicler)') || !first.includes('session 3f2a')) throw new Error(`The session line is not shown: ${first}`)
    if (first.includes('resume:')) throw new Error('The resume command is shown as text instead of a button.')
    await peek.getByTestId('trail-resume').waitFor()
    if ((await peek.getByTestId('trail-resume').getAttribute('title')) !== 'claude --resume 3f2a') throw new Error('The Resume button does not carry the command.')
    await capture(app, page, 'session-1600x900.png')

    // The user adds a link to a task without a trail; it lands in the file and in the list.
    await page.locator('[data-task-id="t-beta"]').click()
    await page.getByTestId('task-peek').getByTestId('task-trail').waitFor()
    if ((await page.getByTestId('task-peek').locator('[data-testid="trail-entry"][data-kind="trail"]').count()) !== 0) throw new Error('A task without a trail shows trail lines.')
    await peek.getByTestId('trail-add').click()
    await peek.getByTestId('trail-url').fill('not a link')
    await peek.getByTestId('trail-save').click()
    await peek.getByTestId('trail-error').waitFor()
    await peek.getByTestId('trail-url').fill('https://chatgpt.com/share/abc')
    await peek.getByTestId('trail-label').fill('Chat where we planned it')
    await peek.getByTestId('trail-save').click()
    await peek.locator('[data-testid="trail-entry"][data-kind="trail"]').waitFor()
    const added = await peek.locator('[data-testid="trail-entry"][data-kind="trail"]').first().innerText()
    if (!added.includes('Me') || !added.includes('Chat where we planned it')) throw new Error(`The added link is not shown: ${added}`)
    let file = ''
    for (let attempt = 0; attempt < 40; attempt += 1) {
      file = readFileSync(join(vault, 'Tasks', 'beta.md'), 'utf8')
      if (file.includes('## Trail')) break
      await page.waitForTimeout(250)
    }
    if (!/## Trail\n\n- \d{4}-\d{2}-\d{2} \d{2}:\d{2} · Me · \[Chat where we planned it\]\(https:\/\/chatgpt\.com\/share\/abc\)\n/.test(file)) throw new Error(`The trail line did not reach the file: ${file}`)
    if (!file.includes('Plain body.')) throw new Error('The body was lost.')
    // The body editor shows the new section too, so nothing is hidden from the user.
    await peek.getByTestId('task-body').getByText('Chat where we planned it').waitFor()
    await capture(app, page, 'link-1600x900.png')
    console.log('stage 14 e2e ok')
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
