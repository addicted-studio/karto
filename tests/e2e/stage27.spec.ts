/**
 * Stage 27: capture and Today. One line on Home becomes a note in inbox/ or, with a bang, a task in the Inbox;
 * Today lists the day's tasks (overdue, due today, in progress, important) with a checkbox that finishes one,
 * and shows the day's note under them; Day in Settings keeps the reminder switches.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-27')

function taskFile(id: string, title: string, fields: Record<string, string>): string {
  const base: Record<string, string> = { status: 'backlog', priority: 'p2', important: 'false', due_date: 'null', inbox: 'false', ...fields }
  return [
    '---', 'flow:', '  schema: 1', '  kind: task', `  id: "${id}"`, `  title: "${title}"`, '  area: work', '  project_id: null',
    `  status: ${base.status}`, '  assignee_id: null', `  priority: ${base.priority}`, `  important: ${base.important}`, `  due_date: ${base.due_date}`,
    `  inbox: ${base.inbox}`, '  created_at: "2026-11-01T10:00:00Z"', '  updated_at: "2026-11-01T10:00:00Z"', '  completed_at: null', '---', '', title, '',
  ].join('\n')
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage27-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(join(vault, 'Tasks'), { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  const now = new Date()
  const stamp = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const yesterday = new Date(now.getTime() - 86_400_000)
  const nextWeek = new Date(now.getTime() + 7 * 86_400_000)
  writeFileSync(join(vault, 'Tasks', 'late.md'), taskFile('11111111-1111-4111-8111-111111111111', 'Late invoice', { due_date: `"${stamp(yesterday)}"`, priority: 'p1' }))
  writeFileSync(join(vault, 'Tasks', 'today.md'), taskFile('22222222-2222-4222-8222-222222222222', 'Call the bank', { due_date: `"${stamp(now)}"` }))
  writeFileSync(join(vault, 'Tasks', 'working.md'), taskFile('33333333-3333-4333-8333-333333333333', 'Write the brief', { status: 'in_progress' }))
  writeFileSync(join(vault, 'Tasks', 'star.md'), taskFile('44444444-4444-4444-8444-444444444444', 'Visa papers', { important: 'true', priority: 'p0' }))
  writeFileSync(join(vault, 'Tasks', 'later.md'), taskFile('55555555-5555-4555-8555-555555555555', 'Someday', { due_date: `"${stamp(nextWeek)}"` }))
  writeFileSync(join(vault, 'Tasks', 'done.md'), taskFile('66666666-6666-4666-8666-666666666666', 'Already done', { status: 'done', important: 'true' }))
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

    // Capture on Home: a note lands in inbox/ with the moment and the first words in its name.
    const box = page.getByTestId('capture-input').first()
    await box.fill('Idea for the landing page')
    await page.keyboard.press('Enter')
    await page.getByTestId('capture-done').first().waitFor({ timeout: 10_000 })
    const inbox = readdirSync(join(vault, 'inbox'))
    if (inbox.length !== 1 || !inbox[0]!.endsWith(' Idea for the landing page.md')) throw new Error(`The note did not land in inbox/: ${inbox.join(', ')}`)
    const noteText = readFileSync(join(vault, 'inbox', inbox[0]!), 'utf8')
    if (!noteText.includes('type: inbox') || !noteText.includes('Idea for the landing page')) throw new Error(`The note's text is off:\n${noteText}`)
    // A bang makes a task in the Inbox, important with two bangs, priority with a digit.
    await box.fill('!!1 Pay the rent')
    await page.keyboard.press('Enter')
    await page.getByTestId('capture-done').first().filter({ hasText: 'Task added' }).waitFor({ timeout: 10_000 })
    await page.waitForTimeout(600)
    const rent = readdirSync(join(vault, 'Tasks')).map((name) => readFileSync(join(vault, 'Tasks', name), 'utf8')).find((text) => text.includes('title: "Pay the rent"'))
    if (!rent || !rent.includes('priority: p1') || !rent.includes('important: true') || !rent.includes('inbox: true')) throw new Error(`The captured task is off:\n${rent ?? 'missing'}`)
    await capture(app, page, 'capture-1600x900.png')

    // Today: the day's list in order, the later and the done task left out; the captured task is in the Inbox, not here.
    await page.getByTestId('nav-home').click()
    await page.getByTestId('today-tasks').waitFor({ timeout: 10_000 })
    await page.waitForFunction(`document.querySelector('[data-testid="today-tasks"]')?.getAttribute('data-count') === '4'`, undefined, { timeout: 10_000 })
    const order = await page.locator('[data-testid="today-item"]').evaluateAll((items) => items.map((item) => `${item.querySelector('[data-testid="today-title"]')?.textContent}:${item.getAttribute('data-reason')}`))
    const expected = ['Late invoice:overdue', 'Call the bank:due', 'Write the brief:in_progress', 'Visa papers:important']
    if (JSON.stringify(order) !== JSON.stringify(expected)) throw new Error(`Today's order: ${order.join(' | ')}`)
    // Looking at Today writes nothing; the day's note is made when the person opens it to write.
    await page.getByTestId('today-note').waitFor()
    if (existsSync(join(vault, 'Daily', `${stamp(now)}.md`))) throw new Error("Looking at Today made the day's note.")
    await page.getByTestId('today-open-note').click()
    await page.getByTestId('note-title').waitFor({ timeout: 10_000 })
    if (!existsSync(join(vault, 'Daily', `${stamp(now)}.md`))) throw new Error("Start the note did not make the day's note.")
    await page.getByTestId('nav-home').click()
    await page.getByTestId('today-tasks').waitFor({ timeout: 10_000 })
    await capture(app, page, 'today-1600x900.png')
    // The checkbox finishes a task: it leaves the list and its file says done.
    await page.locator('[data-testid="today-item"]', { hasText: 'Call the bank' }).getByTestId('today-check').click()
    await page.waitForFunction(`document.querySelector('[data-testid="today-tasks"]')?.getAttribute('data-count') === '3'`, undefined, { timeout: 10_000 })
    await page.waitForTimeout(500)
    if (!readFileSync(join(vault, 'Tasks', 'today.md'), 'utf8').includes('status: done')) throw new Error('The checkbox did not finish the task.')

    // Day in Settings: the afternoon reminder switches on and lands in settings.json.
    await page.getByTestId('nav-settings').click()
    const afternoon = page.getByTestId('reminder-afternoon')
    await afternoon.waitFor()
    if (await afternoon.isChecked()) throw new Error('The afternoon reminder is on by default.')
    if (!(await page.getByTestId('reminder-morning').isChecked())) throw new Error('The morning reminder is off by default.')
    await afternoon.click()
    await page.waitForFunction(`document.querySelector('[data-testid="reminder-afternoon"]')?.checked === true`, undefined, { timeout: 10_000 })
    await page.waitForTimeout(400)
    const settings = JSON.parse(readFileSync(join(support, 'settings.json'), 'utf8')) as { afternoonReminder?: boolean; morningReminder?: boolean }
    if (settings.afternoonReminder !== true || settings.morningReminder !== true) throw new Error(`Reminders in settings.json: ${JSON.stringify(settings)}`)
    console.log('stage 27 e2e ok')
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
