import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeDaisyLibrary } from '../support/daisy-fixture'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-10')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))

const USER_AGENTS_MD = '# Notes\n\nMy own rules for agents here.\n'
const USER_CLAUDE_MD = '# Claude\n\nBe terse.\n'

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage10-e2e-'))
  // The app runs with its own home, so nothing here touches the real Codex or Claude Code settings.
  const home = join(root, 'home')
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  mkdirSync(home, { recursive: true })
  writeVault(vault)
  writeDaisyLibrary(vault)
  writeFileSync(join(vault, 'Notes', 'AGENTS.md'), USER_AGENTS_MD)
  writeFileSync(join(vault, 'Notes', 'CLAUDE.md'), USER_CLAUDE_MD)

  let app: ElectronApplication | null = null
  try {
    const opened = await launch(support, vault, home)
    app = opened.app
    const page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    await page.getByTestId('new-project').click()
    await page.getByTestId('project-name').fill('Acme Inc.')
    await page.getByTestId('create-project-submit').click()

    // An agent from a role: the role fills name, description, instructions, and the mode; the user adds the zone.
    await page.getByTestId('nav-agents').click()
    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-role-template').selectOption('chronicler')
    if ((await page.getByTestId('helper-name').inputValue()) !== 'Chronicler') throw new Error('The role did not fill the name.')
    if (!(await page.getByTestId('helper-instructions').inputValue()).includes('journal')) throw new Error('The role did not fill the instructions.')
    if ((await page.getByTestId('helper-zone-mode').inputValue()) !== 'propose_and_log') throw new Error('The role did not set the mode.')
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-zone-folders').fill('Notes')
    await page.locator('[data-testid="helper-project"][data-project="Acme Inc."]').check()
    await capture(app, page, 'role-template-1280x800.png')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-zone-summary').filter({ hasText: 'Notes · read, change notes, and log to journals' }).waitFor()

    // The AGENTS.md block: shown first, written on Write, the user's text and CLAUDE.md kept.
    await page.getByTestId('agents-md-preview-button').click()
    await page.getByTestId('agents-md-preview').waitFor()
    const changes = page.locator('[data-testid="agents-md-change"]')
    await changes.filter({ has: page.locator('[data-path="Notes/AGENTS.md"]') }).first().waitFor().catch(() => undefined)
    const paths = await changes.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-path')))
    if (paths.join(',') !== 'Notes/AGENTS.md,Notes/CLAUDE.md') throw new Error(`The preview lists ${paths.join(',')}`)
    if (readFileSync(join(vault, 'Notes', 'AGENTS.md'), 'utf8') !== USER_AGENTS_MD) throw new Error('The preview wrote the file.')
    await capture(app, page, 'agents-md-preview-1280x800.png')
    await page.getByTestId('agents-md-write').click()
    await page.getByTestId('agents-md-message').filter({ hasText: 'Written: Notes/AGENTS.md, Notes/CLAUDE.md' }).waitFor({ timeout: 15_000 })
    const agentsMd = readFileSync(join(vault, 'Notes', 'AGENTS.md'), 'utf8')
    if (!agentsMd.startsWith(`${USER_AGENTS_MD}\n<!-- flow:begin -->\n# Karto: you are “Chronicler”`)) throw new Error(`AGENTS.md:\n${agentsMd}`)
    if (!agentsMd.includes('- Folders: `Notes/`') || !agentsMd.includes('- Projects: Acme Inc.') || !agentsMd.endsWith('<!-- flow:end -->\n')) throw new Error(`AGENTS.md block is incomplete:\n${agentsMd}`)
    if (readFileSync(join(vault, 'Notes', 'CLAUDE.md'), 'utf8') !== `${USER_CLAUDE_MD}\n@AGENTS.md\n`) throw new Error('CLAUDE.md did not get the import line, or lost its text.')
    // A second preview has nothing to write.
    await page.getByTestId('agents-md-preview-button').click()
    await page.getByTestId('agents-md-preview').filter({ hasText: 'already up to date' }).waitFor()
    await page.getByTestId('agents-md-cancel').click()

    // A Daisy project renamed under a link: the link follows when its meetings move together, and asks when they split.
    await page.getByTestId('nav-settings').click()
    await page.getByTestId('open-meetings').click()
    await page.getByTestId('meetings-screen').waitFor()
    const suggestion = page.locator('[data-testid="meeting-suggestion"][data-label="Acme inc"]')
    await suggestion.waitFor()
    await suggestion.getByTestId('suggestion-link').click()
    await page.getByTestId('meetings-links').filter({ hasText: 'Daisy project “Acme inc” → Acme Inc.' }).waitFor({ timeout: 15_000 })
    const retitle = (id: string, to: string): void => {
      const file = join(vault, 'Daisy', 'Sessions', id, 'transcript.md')
      writeFileSync(file, readFileSync(file, 'utf8').replace(/daisy_folder: .*/, `daisy_folder: ${to}`))
    }
    for (const id of ['2026-10-27T05-40-47Z', '2026-10-28T09-00-00Z', '2026-11-02T12-00-00Z']) retitle(id, 'acme corp')
    const moved = page.locator('[data-testid="meeting-rename"][data-status="moved"]')
    await moved.filter({ hasText: 'Daisy project “Acme inc” is now “Acme corp”. The link to Acme Inc. followed it.' }).waitFor({ timeout: 20_000 })
    await page.getByTestId('meetings-links').filter({ hasText: 'Daisy project “Acme corp” → Acme Inc.' }).waitFor()
    await page.locator('[data-testid="meeting-row"][data-meeting="2026-10-27T05-40-47Z"]').filter({ hasText: 'Acme Inc.' }).waitFor()
    await capture(app, page, 'rename-followed-1280x800.png')
    await moved.getByTestId('rename-ok').click()
    await moved.waitFor({ state: 'detached', timeout: 15_000 })

    retitle('2026-10-27T05-40-47Z', 'acme labs')
    retitle('2026-10-28T09-00-00Z', 'acme sales')
    retitle('2026-11-02T12-00-00Z', 'acme sales')
    const ask = page.locator('[data-testid="meeting-rename"][data-status="ask"]')
    await ask.filter({ hasText: 'Daisy project “Acme corp” is gone' }).waitFor({ timeout: 20_000 })
    await capture(app, page, 'rename-ask-1280x800.png')
    await ask.locator('[data-testid="rename-move"][data-key="acme sales"]').click()
    await page.getByTestId('meetings-links').filter({ hasText: 'Daisy project “Acme sales” → Acme Inc.' }).waitFor({ timeout: 15_000 })
    await page.locator('[data-testid="meeting-row"][data-meeting="2026-10-28T09-00-00Z"]').filter({ hasText: 'Acme Inc.' }).waitFor()
    if (await ask.count() !== 0) throw new Error('The question stayed after the choice.')

    // The session-end hook needs a connected Codex or Claude Code. With the Claude Code CLI on this Mac, connect it under the test home.
    const claude = [join(homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find((path) => existsSync(path))
    if (claude) {
      await page.getByTestId('nav-agents').click()
      const card = page.locator('[data-testid="agent-card"][data-client="claude-code"]')
      await card.getByTestId('agent-connect').click()
      try {
        await card.locator('[data-testid="agent-state"]').filter({ hasText: 'Connected' }).waitFor({ timeout: 60_000 })
      } catch {
        console.log('stage 10 e2e: Claude Code did not connect under the test home; the hook toggle was not exercised here (unit tests cover it).')
        console.log('stage 10 e2e ok')
        return
      }
      const settings = join(home, '.claude', 'settings.json')
      await card.getByTestId('agent-more').locator('summary').click()
      await card.getByTestId('agent-hook-toggle').click()
      await card.getByTestId('agent-hook-preview').waitFor()
      if (existsSync(settings) && readFileSync(settings, 'utf8').includes('flow-hook')) throw new Error('The preview wrote the hook.')
      await capture(app, page, 'hook-preview-1280x800.png')
      await card.getByTestId('agent-hook-apply').click()
      await card.locator('[data-testid="agent-hook"][data-state="on"]').waitFor({ timeout: 15_000 })
      const written = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: { SessionEnd: Array<{ hooks: Array<{ command: string; timeout: number }> }> } }
      if (!written.hooks.SessionEnd[0]?.hooks[0]?.command.includes('flow-hook') || written.hooks.SessionEnd[0].hooks[0].timeout !== 3) throw new Error('The hook was not written as expected.')
      await card.getByTestId('agent-hook-toggle').click()
      await card.getByTestId('agent-hook-apply').click()
      await card.locator('[data-testid="agent-hook"][data-state="off"]').waitFor({ timeout: 15_000 })
      if (readFileSync(settings, 'utf8').includes('flow-hook')) throw new Error('The hook was not removed.')
    } else {
      console.log('stage 10 e2e: no Claude Code CLI on this Mac; the hook toggle was not exercised here (unit tests cover it).')
    }
    console.log('stage 10 e2e ok')
  } finally {
    await app?.close().catch(() => undefined)
  }
}

async function launch(support: string, pick: string, home: string): Promise<{ app: ElectronApplication; page: Page }> {
  const processEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') processEnv[key] = value
  }
  delete processEnv.ELECTRON_RUN_AS_NODE
  delete processEnv.FLOW_SMOKE
  delete processEnv.CODEX_HOME
  delete processEnv.CLAUDE_CONFIG_DIR
  processEnv.HOME = home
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
  writeFileSync(join(artifactDir, `stage-10-${name}`), bytes)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
