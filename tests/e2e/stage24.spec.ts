/**
 * Stage 24: Today, New note from a template, and the epic roll-up. Today in the sidebar makes Daily/YYYY-MM-DD.md from templates/daily.md
 * the first time and opens it after; when the last subtask of an epic is done, the epic moves to Review.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-24')

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage24-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'templates'), { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  writeFileSync(join(vault, 'templates', 'decision.md'), '---\ntype: decision\nstatus: accepted\ndate: YYYY-MM-DD\n---\n\n# {{title}}\n\n## Context\n\n')
  writeFileSync(join(vault, 'templates', 'daily.md'), '---\ntype: daily\ndate: YYYY-MM-DD\ntags: [daily]\n---\n\n# {{YYYY-MM-DD}}\n\n## Что важного произошло\n- \n')
  const now = new Date()
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  let app: ElectronApplication | null = null
  let page: Page | null = null
  try {
    const opened = await launch({ FLOW_SETTINGS_DIR: support, FLOW_E2E_PICK: vault })
    app = opened.app
    page = opened.page
    page.on('pageerror', (error) => console.error('[page error]', error.message))
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()
    await page.getByTestId('home').waitFor({ timeout: 20_000 })

    // Today: the note is made from the template; Open to write opens it.
    await page.getByTestId('nav-home').click()
    await page.getByTestId('today-open-note').waitFor({ timeout: 10_000 })
    await page.getByTestId('today-open-note').click()
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    const dailyPath = join(vault, 'Daily', `${stamp}.md`)
    if (!existsSync(dailyPath)) throw new Error(`No daily note at ${dailyPath}.`)
    const text = readFileSync(dailyPath, 'utf8')
    if (!text.includes(`date: ${stamp}\n`) || !text.includes(`# ${stamp}`) || !text.includes('Что важного произошло')) throw new Error(`The daily note was not filled from the template:\n${text}`)
    await page.waitForTimeout(600)
    if (!(await page.locator('[data-testid="note"]').innerText()).includes(stamp)) throw new Error('The daily note did not open.')
    await capture(app, page, 'today-1600x900.png')
    // A second click opens the same note, no second file.
    await page.getByTestId('nav-home').click()
    await page.getByTestId('home').waitFor()
    await page.getByTestId('nav-home').click()
    await page.getByTestId('today-open-note').waitFor({ timeout: 10_000 })
    await page.getByTestId('today-open-note').click()
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    if (readFileSync(dailyPath, 'utf8') !== text) throw new Error('The second Today rewrote the note.')

    // New note from a template: the decision template, a folder that does not exist yet, the name in the title.
    await page.getByTestId('new-note').click()
    await page.getByTestId('new-note-dialog').waitFor()
    await page.getByTestId('template-decision').click()
    await page.getByTestId('new-note-name').fill('Public MIT')
    await page.getByTestId('new-note-folder').fill('business/decisions')
    await page.getByTestId('new-note-submit').click()
    await page.getByTestId('new-note-dialog').waitFor({ state: 'detached', timeout: 10_000 })
    const decision = join(vault, 'business', 'decisions', 'Public MIT.md')
    if (!existsSync(decision)) throw new Error('The decision note was not made.')
    const decisionText = readFileSync(decision, 'utf8')
    if (!decisionText.includes('# Public MIT') || !decisionText.includes(`date: ${stamp}\n`) || !decisionText.includes('## Context')) throw new Error(`The decision note is not from the template:\n${decisionText}`)
    await page.getByTestId('note').waitFor({ timeout: 10_000 })
    await page.waitForTimeout(500)
    if (!(await page.locator('[data-testid="note"]').innerText()).includes('Public MIT')) throw new Error('The new note did not open.')
    await capture(app, page, 'new-note-1600x900.png')
    // The same name again is refused, nothing is overwritten.
    await page.getByTestId('new-note').click()
    await page.getByTestId('new-note-name').fill('Public MIT')
    await page.getByTestId('new-note-folder').fill('business/decisions')
    await page.getByTestId('new-note-submit').click()
    await page.getByTestId('new-note-error').waitFor({ timeout: 10_000 })
    await page.keyboard.press('Escape')
    if (readFileSync(decision, 'utf8') !== decisionText) throw new Error('The duplicate overwrote the note.')

    // Roll-up: an epic with one subtask; the subtask done moves the epic to Review.
    await page.getByTestId('nav-all-tasks').click()
    await page.getByTestId('new-task').click()
    await page.getByTestId('task-title').fill('Design refresh')
    await page.getByTestId('create-task-submit').click()
    await page.getByTestId('task-peek').waitFor()
    await page.getByTestId('subtask-start').click()
    await page.getByTestId('subtask-title').fill('New icons')
    await page.getByTestId('subtask-add').click()
    await page.getByTestId('subtask-row').first().waitFor({ timeout: 10_000 })
    await page.getByTestId('subtask-row').first().click()
    await page.getByTestId('subtask-parent').waitFor({ timeout: 10_000 })
    await page.getByTestId('task-status').click()
    await page.getByRole('menuitemradio', { name: 'Done' }).click()
    const epicInReview = page.locator('[data-testid="column-review"] [data-testid="task-card"]', { has: page.locator('.task-card-title', { hasText: 'Design refresh' }) })
    await epicInReview.waitFor({ timeout: 15_000 })
    await capture(app, page, 'rollup-1600x900.png')

    // Review decides on the row: ✓ Done takes the epic out of the list and into Done.
    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-reviews').click()
    const reviewRow = page.locator('[data-testid="review-row"]', { hasText: 'Design refresh' })
    await reviewRow.waitFor({ timeout: 10_000 })
    await reviewRow.getByTestId('review-done').click()
    await reviewRow.waitFor({ state: 'detached', timeout: 10_000 })
    await page.getByTestId('nav-all-tasks').click()
    await page.locator('[data-testid="column-done"] [data-testid="task-card"]', { has: page.locator('.task-card-title', { hasText: 'Design refresh' }) }).waitFor({ timeout: 10_000 })
    // Agents: with no helper, Connect is off and the screen says so; one click makes Assistant and Connect comes on.
    await page.getByTestId('nav-agents').click()
    // Agents: Connect works with no profile yet; pressing it makes Assistant on the spot, with every top-level folder.
    const cursor = page.locator('[data-testid="agent-card"][data-client="cursor"]')
    await cursor.getByTestId('agent-connect').click()
    await cursor.locator('[data-testid="agent-state"]').filter({ hasText: 'Connected' }).waitFor({ timeout: 15_000 })
    await cursor.getByTestId('agent-more').locator('summary').click()
    const zone = await cursor.getByTestId('agent-zone').innerText()
    if (!zone.includes('business') || !zone.includes('Daily')) throw new Error(`Assistant's zone misses folders: ${zone}`)
    console.log('stage 24 e2e ok')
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
