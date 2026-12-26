import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeDaisyLibrary } from '../support/daisy-fixture'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-9')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage9-e2e-'))
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  writeVault(vault)
  writeDaisyLibrary(vault)
  const daisyBefore = fingerprint(join(vault, 'Daisy'))

  let app: ElectronApplication | null = null
  try {
    const opened = await launch(support, vault)
    app = opened.app
    const page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    // A project whose name matches the Daisy project.
    await page.getByTestId('new-project').click()
    await page.getByTestId('project-name').fill('Acme Inc.')
    await page.getByTestId('create-project-submit').click()

    await page.getByTestId('nav-settings').click()
    await page.getByTestId('open-meetings').click()
    await page.getByTestId('meetings-screen').waitFor()
    await page.getByTestId('meetings-source').filter({ hasText: 'Daisy in Daisy/ · 5 meetings, 2 notes, 1 recording now, 1 not downloaded' }).waitFor()
    const suggestion = page.locator('[data-testid="meeting-suggestion"][data-label="Acme inc"]')
    await suggestion.filter({ hasText: 'looks like your project “Acme Inc.”' }).waitFor()
    if (await page.locator('[data-testid="meeting-suggestion"]').count() !== 1) throw new Error('A suggestion appeared for a pair with no matching name.')
    await capture(app, page, 'meetings-suggestion-1280x800.png')
    await suggestion.getByTestId('suggestion-link').click()
    await page.getByTestId('meetings-links').filter({ hasText: 'Daisy project “Acme inc” → Acme Inc.' }).waitFor({ timeout: 15_000 })
    await page.locator('[data-testid="meeting-row"][data-meeting="2026-10-27T05-40-47Z"]').filter({ hasText: 'Acme Inc.' }).waitFor()
    const demo = await page.locator('[data-testid="meeting-row"][data-meeting="2026-10-24T08-00-00Z"]').count()
    if (demo !== 0) throw new Error('The Daisy demo meeting is listed.')
    await page.locator('[data-testid="meeting-list"][data-title="Daisy notes"] [data-meeting="2026-10-30T11-00-00Z"]').waitFor()

    // A new Daisy meeting in that project appears in the Karto project with no action.
    const fresh = join(vault, 'Daisy', 'Sessions', '2026-11-03T09-00-00Z')
    mkdirSync(fresh)
    writeFileSync(join(fresh, 'transcript.md'), '---\ntitle: "Acme retro"\nstarted: 2026-11-03T09:00:00Z\nduration_sec: 100\ndaisy_folder: acme inc\ndaisy_kind: recording\n---\n\n## Summary\n\nRetro notes.\n\n## Transcript\n\n[00:00] Retro.\n')
    await page.locator('[data-testid="meeting-row"][data-meeting="2026-11-03T09-00-00Z"]').filter({ hasText: 'Acme Inc.' }).waitFor({ timeout: 20_000 })

    // The meeting page: summary, a task from a next action, and Show in Finder (no daisy:// link yet).
    await page.locator('[data-testid="meeting-row"][data-meeting="2026-10-27T05-40-47Z"]').click()
    await page.getByTestId('meeting-detail').waitFor()
    await page.getByTestId('meeting-summary').filter({ hasText: 'Kickoff with Acme, scope agreed' }).waitFor()
    await page.getByTestId('meeting-text').filter({ hasText: 'Hello everyone' }).waitFor()
    await page.getByTestId('meeting-open').filter({ hasText: 'Show in Finder' }).waitFor()
    await capture(app, page, 'meeting-1280x800.png')
    await page.locator('[data-testid="action-to-task"]').first().click()
    await page.getByTestId('meeting-task-open').waitFor({ timeout: 15_000 })
    const taskFiles = readdirSync(join(vault, 'Tasks')).filter((name) => name.toLowerCase().includes('send-the-proposal'))
    if (taskFiles.length !== 1) throw new Error(`The task from the meeting was not written: ${taskFiles.join(',')}`)
    const task = readFileSync(join(vault, 'Tasks', taskFiles[0]!), 'utf8')
    if (!task.includes('kind: meeting') || !task.includes('item_id: "2026-10-27T05-40-47Z"')) throw new Error(`The task does not name its meeting:\n${task}`)
    if (!/project_id: "[0-9a-f-]{36}"/.test(task)) throw new Error('The task did not get the meeting’s project.')

    // The project board shows its meetings.
    await page.getByTestId('meeting-back').click()
    await page.locator('[data-testid="nav-project"][data-project-name="Acme Inc."]').click()
    await page.getByTestId('project-meetings').filter({ hasText: 'Acme kickoff' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'project-meetings-1280x800.png')
    await page.locator('[data-testid="project-meeting"][data-meeting="2026-10-28T09-00-00Z"]').click()
    await page.getByTestId('meeting-detail').filter({ hasText: 'Acme pricing' }).waitFor()

    // Not now is kept; the Beta pair is not suggested again. Unlink removes the link.
    await page.getByTestId('meeting-back').click()
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('open-meetings').click()
    await page.getByTestId('unlink-source').click()
    await page.locator('[data-testid="meeting-suggestion"][data-label="Acme inc"]').waitFor({ timeout: 15_000 })
    await page.getByTestId('suggestion-dismiss').click()
    await page.getByTestId('meetings-links').waitFor({ state: 'detached', timeout: 15_000 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (await page.locator('[data-testid="meeting-suggestion"]').count() !== 0) throw new Error('Not now did not stick.')

    // Only the session this check added may differ from the library as it was.
    const before = new Set(daisyBefore.split('\n'))
    const extra = fingerprint(join(vault, 'Daisy')).split('\n').filter((line) => !before.has(line))
    if (extra.some((line) => !line.startsWith('Sessions/2026-11-03T09-00-00Z/'))) throw new Error(`Karto changed Daisy files:\n${extra.join('\n')}`)
    if (before.size !== fingerprint(join(vault, 'Daisy')).split('\n').length - 1) throw new Error('A Daisy file went missing.')
    console.log('stage 9 e2e ok')
  } finally {
    await app?.close().catch(() => undefined)
  }
}

/** Every file's bytes and mtime under a folder, to prove nothing in it was touched. */
function fingerprint(root: string): string {
  const out: string[] = []
  const walk = (relative: string): void => {
    for (const name of readdirSync(join(root, relative)).sort()) {
      const child = relative ? `${relative}/${name}` : name
      const stat = lstatSync(join(root, child))
      if (stat.isDirectory()) walk(child)
      else out.push(`${child} ${stat.size} ${stat.mtimeMs}`)
    }
  }
  walk('')
  return out.join('\n')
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
  writeFileSync(join(artifactDir, `stage-9-${name}`), bytes)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
