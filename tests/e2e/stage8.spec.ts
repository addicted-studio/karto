import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import { writeVault } from '../support/fixture-vault'

const require = createRequire(import.meta.url)
const electronPath = require('electron') as string
const repoRoot = join(import.meta.dirname, '..', '..')
const mainPath = join(repoRoot, 'out', 'main', 'index.js')
const screenshotDir = join(repoRoot, 'docs', 'screenshots', 'stage-8')
// Cursor's cloud agents collect screenshots from /opt/cursor; elsewhere they go to a temp folder.
const artifactDir = process.env.FLOW_ARTIFACT_DIR
  ?? (existsSync('/opt/cursor') ? '/opt/cursor/artifacts/screenshots' : join(tmpdir(), 'flow-artifacts', 'screenshots'))

/** A Claude Desktop config like a real one, with another server and odd indentation that must survive. */
const DESKTOP_CONFIG = '{\n    "mcpServers": {\n        "daisy": { "command": "/bin/sh", "args": ["-c", "true"] }\n    },\n    "preferences": { "sidebarMode": "chat" }\n}\n'

async function main(): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true })
  mkdirSync(artifactDir, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'flow-stage8-e2e-'))
  // The app runs with its own home, so connecting writes these test configs, never the real ones.
  const home = join(root, 'home')
  const support = join(root, 'support')
  const vault = join(root, 'vault')
  writeVault(vault)
  writeFileSync(join(vault, '.kartoignore'), 'Notes/private/\n')
  mkdirSync(join(vault, 'Notes', 'private'), { recursive: true })
  writeFileSync(join(vault, 'Notes', 'private', 'keys.md'), 'secret\n')
  const desktopConfig = join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  mkdirSync(join(desktopConfig, '..'), { recursive: true })
  writeFileSync(desktopConfig, DESKTOP_CONFIG)

  let app: ElectronApplication | null = null
  let client: Client | null = null
  try {
    const opened = await launch(support, vault, home)
    app = opened.app
    const page = opened.page
    await page.getByTestId('open-folder').click()
    await page.getByTestId('vault-choice-default').click()

    await page.getByTestId('nav-agents').click()
    await page.getByTestId('agents-screen').waitFor()
    await page.getByTestId('agents-privacy').locator('summary').click()
    await page.getByTestId('agents-privacy').filter({ hasText: 'never to a Karto server' }).waitFor()

    // An agent whose zone is the Notes folder, allowed to suggest changes.
    await page.getByTestId('nav-agents').click()
    await page.getByTestId('new-helper').click()
    await page.getByTestId('new-helper-dialog').waitFor()
    await page.getByTestId('helper-name').fill('Ledger')
    await page.getByTestId('helper-role').fill('Chronicler')
    // Codex, not Claude: Claude's key field asks the Keychain, which would prompt under this test home.
    await page.getByTestId('helper-connection').selectOption('codex')
    await page.getByTestId('helper-zone-folders').fill('Notes')
    await page.getByTestId('helper-zone-mode').selectOption('propose')
    await page.getByTestId('helper-submit').click()
    await page.getByTestId('helper-zone-summary').filter({ hasText: 'Notes · read and change notes' }).waitFor()

    await page.getByTestId('nav-agents').click()
    const desktop = page.locator('[data-testid="agent-card"][data-client="claude-desktop"]')
    if (existsSync('/Applications/Claude.app')) {
      await desktop.locator('[data-testid="agent-state"]').filter({ hasText: 'On this Mac' }).waitFor()
    }
    await desktop.getByTestId('agent-more').locator('summary').click()
    await desktop.getByTestId('agent-show-line').click()
    await desktop.locator('.config-preview').waitFor()
    await capture(app, page, 'agents-connect-1280x800.png')
    await desktop.getByTestId('agent-connect').click()
    await desktop.locator('[data-testid="agent-state"]').filter({ hasText: 'Connected' }).waitFor({ timeout: 15_000 })

    const written = JSON.parse(readFileSync(desktopConfig, 'utf8')) as { mcpServers: Record<string, { command: string; args: string[] }>; preferences: unknown }
    if (Object.keys(written.mcpServers).join(',') !== 'daisy,flow') throw new Error(`Claude Desktop config has ${Object.keys(written.mcpServers).join(',')}`)

    // Run the bridge exactly as Claude Desktop would, from the config Karto wrote.
    const entry = written.mcpServers.flow!
    client = new Client({ name: 'claude-desktop-e2e', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args }))
    const ping = await client.callTool({ name: 'karto_ping', arguments: {} }) as { content: Array<{ text: string }> }
    if (!ping.content[0]?.text.includes('"helper": "Ledger"')) throw new Error(`karto_ping answered ${ping.content[0]?.text}`)
    await desktop.locator('[data-testid="agent-state"]').filter({ hasText: 'Works' }).waitFor({ timeout: 15_000 })

    const hidden = await client.callTool({ name: 'vault_read', arguments: { path: 'Notes/private/keys.md' } }) as { isError?: boolean }
    const outside = await client.callTool({ name: 'vault_read', arguments: { path: 'Tasks/research-market.md' } }) as { isError?: boolean }
    if (!hidden.isError || !outside.isError) throw new Error('A read outside the zone was allowed.')
    const read = await client.callTool({ name: 'vault_read', arguments: { path: 'Notes/plain.md' } }) as { content: Array<{ text: string }> }
    const note = JSON.parse(read.content[0]!.text) as { text: string; base_hash: string }
    const proposed = await client.callTool({ name: 'propose_change', arguments: { path: 'Notes/plain.md', base_hash: note.base_hash, content: `${note.text}Added by Ledger.\n`, reason: 'Add a closing line' } }) as { isError?: boolean }
    if (proposed.isError) throw new Error('propose_change failed.')
    if (readFileSync(join(vault, 'Notes', 'plain.md'), 'utf8').includes('Added by Ledger.')) throw new Error('The agent wrote the note directly.')
    await page.getByTestId('agents-log').filter({ hasText: 'Refused' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'agents-verified-1280x800.png')

    await page.getByTestId('nav-home').click()
    await page.getByTestId('nav-reviews').click()
    const suggestion = page.locator('[data-testid="agent-suggestion"][data-path="Notes/plain.md"]')
    await suggestion.filter({ hasText: 'Ledger via Claude Desktop: Add a closing line' }).waitFor({ timeout: 15_000 })
    await capture(app, page, 'agents-review-1280x800.png')
    await suggestion.getByTestId('agent-suggestion-accept').click()
    await suggestion.waitFor({ state: 'detached', timeout: 15_000 })
    if (!readFileSync(join(vault, 'Notes', 'plain.md'), 'utf8').endsWith('Added by Ledger.\n')) throw new Error('Accept did not write the change.')

    await page.getByTestId('nav-agents').click()
    await desktop.getByTestId('agent-disconnect').click()
    await desktop.locator('[data-testid="agent-state"]').filter({ hasText: /On this Mac|Not installed/ }).waitFor({ timeout: 15_000 })
    if (readFileSync(desktopConfig, 'utf8') !== DESKTOP_CONFIG) throw new Error('Disconnect did not give back the original Claude Desktop config.')
    console.log('stage 8 e2e ok')
  } finally {
    await client?.close().catch(() => undefined)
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
  writeFileSync(join(artifactDir, `stage-8-${name}`), bytes)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
