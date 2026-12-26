/**
 * Stage 30: voice notes from Daisy land in the inbox on their own. A note spoken into Daisy (a `note` session
 * with audio, in Daisy's inbox) becomes inbox/<moment> <title>.md with its summary and transcript; one in which
 * Daisy heard an action becomes a task in the Inbox; a second pass adds nothing; Daisy's folder is untouched.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeDaisyLibrary } from '../support/daisy-fixture'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-30')

function session(sessions: string, id: string, fields: Record<string, string>, body: string, summary: object): void {
  const folder = join(sessions, id)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'summary.json'), JSON.stringify(summary))
  writeFileSync(join(folder, 'transcript.md'), `---\n${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n\n${body}`)
}

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage30-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(vault, { recursive: true })
  writeFileSync(join(vault, 'Hello.md'), '# Hello\n')
  writeDaisyLibrary(vault)
  const sessions = join(vault, 'Daisy', 'Sessions')
  const today = new Date()
  const iso = (hour: number): string => new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, 10).toISOString()
  const idOf = (stamp: string): string => stamp.replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')
  const spoken = idOf(iso(8))
  session(sessions, spoken, { title: 'Idea for the landing page', started: iso(8), duration_sec: '35', daisy_kind: 'note', daisy_folder: 'inbox', daisy_system_audio_status: 'off' },
    '## Summary\n\nA shorter headline.\n\n## Transcript\n\n[00:00] Me: The landing page needs a shorter headline, something about less noise.\n',
    { summary: 'The landing page needs a shorter headline: less noise, more signal.', sections: [], actionItems: [], clientFollowUp: '' })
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

    // A second note is spoken while Karto runs, this one with an action in it. The change wakes the import.
    await page.waitForTimeout(1500)
    const action = idOf(iso(9))
    session(sessions, action, { title: 'Call the bank', started: iso(9), duration_sec: '12', daisy_kind: 'note', daisy_folder: 'inbox' },
      '## Transcript\n\n[00:00] Me: Call the bank on Monday about the card.\n',
      { summary: 'Call the bank on Monday about the card.', sections: [], actionItems: ['Call the bank on Monday'], clientFollowUp: '' })
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline && !(existsSync(join(vault, 'inbox')) && readdirSync(join(vault, 'inbox')).length === 1 && existsSync(join(vault, 'Tasks')) && readdirSync(join(vault, 'Tasks')).some((name) => name.includes('call-the-bank')))) {
      await page.waitForTimeout(500)
    }
    const inbox = existsSync(join(vault, 'inbox')) ? readdirSync(join(vault, 'inbox')) : []
    if (inbox.length !== 1 || !inbox[0]!.endsWith(' Idea for the landing page.md')) throw new Error(`The spoken note did not land in inbox/: ${inbox.join(', ')}`)
    const note = readFileSync(join(vault, 'inbox', inbox[0]!), 'utf8')
    if (!note.includes('type: inbox') || !note.includes(`source_item: ${spoken}`) || !note.includes('less noise, more signal') || !note.includes('## Transcript')) throw new Error(`The note's text is off:\n${note}`)
    const taskName = readdirSync(join(vault, 'Tasks')).find((name) => name.includes('call-the-bank'))
    if (!taskName) throw new Error('The note with an action did not become a task.')
    const task = readFileSync(join(vault, 'Tasks', taskName), 'utf8')
    if (!task.includes('inbox: true') || !task.includes('- [ ] Call the bank on Monday') || !task.includes(`item_id: "${action}"`)) throw new Error(`The task is off:\n${task}`)

    // The Inbox shows the task; the note opens from the inbox folder.
    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-inbox').click()
    await page.locator('[data-testid="inbox-task"]', { hasText: 'Call the bank' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'voice-task-1600x900.png')
    await page.getByTestId('nav-knowledge').click().catch(() => undefined)
    await page.locator('[data-entry="inbox"]').click()
    await page.locator(`[data-entry="${inbox[0]!}"]`).click()
    await page.locator('[data-testid="note"]', { hasText: 'less noise, more signal' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'voice-note-1600x900.png')

    // Nothing is added twice: the spoken note's folder is as Daisy left it, and a minute of passes adds no file.
    await page.waitForTimeout(2500)
    if (readdirSync(join(vault, 'inbox')).length !== 1) throw new Error('The note was taken twice.')
    if (readdirSync(join(sessions, spoken)).sort().join(',') !== 'summary.json,transcript.md') throw new Error('Daisy’s folder was written to.')
    console.log('stage 30 e2e ok')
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
